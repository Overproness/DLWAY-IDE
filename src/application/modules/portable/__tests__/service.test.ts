import { describe, expect, it } from 'vitest';
import type { PortableEnv, PortableRun } from '../../../../domain/modules/portable';
import { deviceLabel, envAdvice, foldEvents, formatDuration, formatMetric, lossCurve, noticesOf, runProgress, runStateLabel } from '../service';

const env = (over: Partial<PortableEnv> = {}): PortableEnv => ({
    python: '3.11.9',
    pythonPath: 'C:/py/python.exe',
    version: '3.11.9',
    packages: { numpy: '2', pandas: '2', pyarrow: '17', safetensors: '0.5', torch: '2.14.1+cu126' },
    torch: { version: '2.14.1+cu126', cudaBuild: '12.6', cudaAvailable: true },
    device: { name: 'NVIDIA GeForce RTX 3050 6GB Laptop GPU', memoryBytes: 6 * 1024 ** 3, capability: '8.6' },
    mps: false,
    missing: [],
    nvidiaGpu: 'NVIDIA GeForce RTX 3050 6GB Laptop GPU',
    recommend: 'ready',
    ...over,
});

const run = (over: Partial<PortableRun> = {}): PortableRun => ({
    id: 'run_1', state: 'running', designId: 'mg_1', status: null, runtime: null, device: null, epochsDone: null, totalEpochs: null,
    loss: null, valLoss: null, accuracy: null, valAccuracy: null, durationMs: null, updatedMs: null, canResume: false, note: null, onnx: null, ...over,
});

describe('the device a run will use', () => {
    it('names the card, its memory and the CUDA build before the run starts', () => {
        expect(deviceLabel(env())).toBe('NVIDIA GeForce RTX 3050 6GB Laptop GPU · 6 GB · CUDA 12.6');
        expect(deviceLabel(env({ device: { name: 'Big', memoryBytes: 24 * 1024 ** 3, capability: '9.0' } }))).toBe('Big · 24 GB · CUDA 12.6');
    });
    it('says CPU only when torch cannot use a card, and what it is doing while it checks', () => {
        expect(deviceLabel(env({ torch: { version: '2.7.1+cpu', cudaBuild: null, cudaAvailable: false }, device: undefined }))).toBe('CPU only');
        expect(deviceLabel(env({ torch: { version: '2', cudaBuild: null, cudaAvailable: false }, device: undefined, mps: true }))).toBe('Apple GPU (MPS)');
        expect(deviceLabel(null)).toMatch(/Checking/);
    });
});

describe('what to do about the environment', () => {
    it('is ready with no button when torch can use the card', () => {
        const advice = envAdvice(env());
        expect(advice.tone).toBe('ok');
        expect(advice.action).toBe('none');
        expect(advice.text).toContain('RTX 3050');
    });
    it('offers the packages when some are missing, naming them', () => {
        const advice = envAdvice(env({ recommend: 'install-requirements', missing: ['pyarrow', 'safetensors'], torch: undefined }));
        expect(advice.action).toBe('install-requirements');
        expect(advice.text).toContain('pyarrow, safetensors');
    });
    it('offers the CUDA build when a card is there and torch is the CPU build', () => {
        const advice = envAdvice(env({ recommend: 'install-cuda-torch', torch: { version: '2.7.1+cpu', cudaBuild: null, cudaAvailable: false }, device: undefined }));
        expect(advice.action).toBe('install-cuda-torch');
        expect(advice.text).toContain('CPU-only build');
        expect(advice.text).toContain('RTX 3050');
    });
    it('says plainly that a run will be slow when there is no card', () => {
        const advice = envAdvice(env({ recommend: 'cpu-only', nvidiaGpu: null, torch: { version: '2.7.1+cpu', cudaBuild: null, cudaAvailable: false }, device: undefined }));
        expect(advice.tone).toBe('info');
        expect(advice.action).toBe('none');
        expect(advice.text).toMatch(/CPU/);
    });
});

describe('runs', () => {
    it('are named as the web Studio names them', () => {
        expect(runStateLabel(run({ state: 'finished', status: 'completed' }))).toBe('Completed');
        expect(runStateLabel(run({ state: 'finished', status: 'stopped' }))).toBe('Stopped');
        expect(runStateLabel(run({ state: 'finished', status: 'failed' }))).toBe('Failed');
        expect(runStateLabel(run({ state: 'incomplete', canResume: true }))).toBe('Incomplete (can resume)');
        expect(runStateLabel(run({ state: 'not-started' }))).toBe('Not started');
        expect(runStateLabel(run({ state: 'unreadable' }))).toBe('Unreadable');
    });
    it('have a progress from the epochs, full when completed, none when the length is unknown', () => {
        expect(runProgress(run({ epochsDone: 5, totalEpochs: 20 }))).toBe(0.25);
        expect(runProgress(run({ state: 'finished', status: 'completed', epochsDone: 5, totalEpochs: 5 }))).toBe(1);
        expect(runProgress(run({ epochsDone: 30, totalEpochs: 20 }))).toBe(1);
        expect(runProgress(run({}))).toBeNull();
    });
    it('show numbers to a fixed width and a dash when there is none', () => {
        expect(formatMetric(0.123456)).toBe('0.1235');
        expect(formatMetric(null)).toBe('–');
        expect(formatMetric(Number.NaN)).toBe('–');
        expect(formatDuration(42_000)).toBe('42 s');
        expect(formatDuration(125_000)).toBe('2 min 5 s');
        expect(formatDuration(3_900_000)).toBe('1 h 5 min');
        expect(formatDuration(null)).toBe('–');
    });
});

describe('a live run', () => {
    const events = [
        { kind: 'started', t: 1, device: 'cuda:0' },
        { kind: 'epoch', t: 2, epoch: 1, totalEpochs: 10, loss: 0.9, valLoss: 1.0, accuracy: 0.5 },
        { kind: 'checkpoint', t: 3 },
        { kind: 'something-new-later', t: 4 },
        { kind: 'epoch', t: 5, epoch: 2, totalEpochs: 10, loss: 0.7 },
    ];
    it('folds its events into the numbers in the table and skips a kind it does not know', () => {
        const folded = foldEvents(run(), events);
        expect(folded).toMatchObject({ device: 'cuda:0', epochsDone: 2, totalEpochs: 10, loss: 0.7, valLoss: null, accuracy: null });
    });
    it('draws one point per epoch, in order, and keeps the last of a repeated epoch', () => {
        const curve = lossCurve([...events, { kind: 'epoch', epoch: 1, loss: 0.8, valLoss: 0.95 }]);
        expect(curve.map((p) => p.epoch)).toEqual([1, 2]);
        expect(curve[0]).toEqual({ epoch: 1, loss: 0.8, valLoss: 0.95 });
        expect(curve[1].valLoss).toBeNull();
    });
    it('collects what the runner warned about, and why it failed', () => {
        expect(noticesOf([
            { kind: 'warning', message: 'Early stopping: valLoss did not improve' },
            { kind: 'recovery', message: 'Out of memory: split the batch in two' },
            { kind: 'failed', message: 'NON_FINITE_LOSS' },
            { kind: 'epoch', epoch: 1 },
        ])).toEqual(['Early stopping: valLoss did not improve', 'Out of memory: split the batch in two', 'NON_FINITE_LOSS']);
    });
});
