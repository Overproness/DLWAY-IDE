import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
    invoke: async (command: string) => (command === 'pyenv_gpu' ? { name: 'RTX 3050', driver: '1', cuda: '12.4', utilization: 0, memoryUsedMb: 1024, memoryTotalMb: 6144 } : null),
}));

const GB = 1024 ** 3;
const MB = 1024 ** 2;

describe('training memory advice', () => {
    it("reads the card's memory as pyenv_gpu reports it, and a run may use the guard's share of what is free", async () => {
        const { gpuMemory } = await import('../training/memory');
        expect(gpuMemory()).toBeNull(); // asked now, known next time
        await new Promise((resolve) => setTimeout(resolve, 0));
        const card = gpuMemory();
        expect(card).toMatchObject({ name: 'RTX 3050', totalBytes: 6 * GB, freeBytes: 5 * GB });
        expect(card!.limitBytes).toBeCloseTo(5 * GB * 0.95);
    });

    it('suggests the largest power-of-two batch that leaves a tenth of the limit spare', async () => {
        const { largestBatch } = await import('../training/memory');
        // 200 MB that does not grow with the batch, 10 MB per row at batch 32 (520 MB at the peak), 4 GB to use.
        const best = largestBatch({ batchSize: 32, peakBytes: 200 * MB + 320 * MB, staticBytes: 200 * MB }, 4 * GB);
        expect(best?.batchSize).toBe(256); // (3.6 GB - 200 MB) / 10 MB ≈ 348 → 256
        expect(best!.peakBytes).toBeLessThan(4 * GB * 0.9);
        expect(largestBatch({ batchSize: 32, peakBytes: 4 * GB, staticBytes: 3.9 * GB }, 4 * GB)).toBeNull();
    });

    it('reads a probe: too big gets a smaller fitting size, roomy gets a larger one, a good fit gets none', async () => {
        const { adviceFromProbe } = await import('../training/memory');
        const base = { device: 'cuda', name: 'RTX', totalBytes: 6 * GB, freeBytes: 5 * GB, limitBytes: 4.75 * GB, baselineBytes: 10 * MB };
        const tooBig = adviceFromProbe({ ...base, chosen: 512, sizes: [{ batchSize: 128, peakBytes: 1.5 * GB, seconds: 0.1 }, { batchSize: 256, peakBytes: 3 * GB, seconds: 0.2 }], outOfMemoryAt: 512, largestFitting: 256 });
        expect(tooBig.suggestion?.batchSize).toBe(256);
        const roomy = adviceFromProbe({ ...base, chosen: 32, sizes: [32, 64, 128, 256].map((b) => ({ batchSize: b, peakBytes: 100 * MB + b * 4 * MB, seconds: 0.01 })), outOfMemoryAt: null, largestFitting: 256 });
        expect(roomy.suggestion?.batchSize).toBe(256);
        expect(roomy.lines.some((l) => l.includes('(the design'))).toBe(true);
        // 8,000 training rows: 4096 fits, but 512 is the largest that leaves ten steps an epoch.
        const many = [64, 128, 256, 512, 1024, 2048, 4096].map((b) => ({ batchSize: b, peakBytes: 50 * MB + b * 0.4 * MB, seconds: 0.01 }));
        const capped = adviceFromProbe({ ...base, chosen: 64, sizes: many, outOfMemoryAt: null, largestFitting: 4096, trainRows: 8000 });
        expect(capped.suggestion?.batchSize).toBe(512);
        const small = adviceFromProbe({ ...base, chosen: 64, sizes: many, outOfMemoryAt: null, largestFitting: 4096, trainRows: 1000 });
        expect(small.suggestion).toBeNull();
        expect(small.lines.at(-1)).toContain('keep 64');
        const fine = adviceFromProbe({ ...base, chosen: 64, sizes: [{ batchSize: 64, peakBytes: 2 * GB, seconds: 0.1 }, { batchSize: 128, peakBytes: 4 * GB, seconds: 0.2 }], outOfMemoryAt: null, largestFitting: 64 });
        expect(fine.suggestion).toBeNull();
        expect(adviceFromProbe({ device: 'cpu', chosen: 32, sizes: [], outOfMemoryAt: null, largestFitting: null }).suggestion).toBeNull();
    });

    it('reads the first step of a run', async () => {
        const { adviceFromRun } = await import('../training/memory');
        const roomy = adviceFromRun({ peakBytes: 300 * MB, allocatedBytes: 100 * MB, capBytes: 4 * GB }, 32);
        expect(roomy?.suggestion?.batchSize).toBeGreaterThanOrEqual(128);
        expect(adviceFromRun({ peakBytes: 3.8 * GB, allocatedBytes: 1 * GB, capBytes: 4 * GB }, 32)?.suggestion).toBeNull();
        expect(adviceFromRun({ peakBytes: null }, 32)).toBeNull();
        // 2,000 rows: at most 128 (ten steps an epoch), however much room the card has.
        expect(adviceFromRun({ peakBytes: 300 * MB, allocatedBytes: 100 * MB, capBytes: 4 * GB }, 32, 2000)?.suggestion?.batchSize).toBe(128);
        expect(adviceFromRun({ peakBytes: 300 * MB, allocatedBytes: 100 * MB, capBytes: 4 * GB }, 32, 500)?.suggestion).toBeNull();
    });
});
