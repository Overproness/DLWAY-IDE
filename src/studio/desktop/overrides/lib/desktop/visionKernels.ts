// PrepFlow's picture steps on large pictures, run natively (docs/mvs/decisions.md D-27). The page runs lib/vision on
// every picture of a column; on a 3000 × 2000 photo a median blur takes 2.6 seconds there. Rust has the same operations
// (src-tauri domain/analytics/vision, held to the web's pixels by the golden test) and runs a picture's rows in parallel;
// the two slowest, on large pictures, are sent to it, the rest run in the page (see NATIVE_FROM_PIXELS).
//
// The web's step still reads and writes the pictures and assembles its columns: a build patch
// (scripts/vite-studio.mjs) has it call `applyStepNative` where it called `applyStep`. A small picture, an operation
// Rust does not have, or any failure runs the web's own `applyStep`, so a step's result is the page's. PrepFlow runs
// these steps in its worker, which cannot call Tauri: there the request goes to the frame on a BroadcastChannel
// (host/workerNative.ts).
import { invoke } from '@tauri-apps/api/core';
import type { Raster } from '@/lib/vision/image';
import { applyStep, stepProblem, type VisionStep } from '@/lib/vision/pipeline';
import { nativeOff } from './nativeSwitch';

/**
 * The operations that go to Rust, with the size from which a picture is sent. Rust has fourteen (src-tauri
 * domain/analytics/vision `apply_step`, each held to the web's pixels by the golden test), but a picture crosses to Rust
 * and back at about 22 ms a megabyte (500 ms for a 3000 × 2000 photo, before any work), so only where the page is much
 * slower than that does it pay. Measured 6 December 2026, one call on a 1024 × 768 picture / on a 3000 × 2000 one: median
 * blur 105 / 750 ms in Rust against 334 ms / 2.6 s in the page; bilateral 120 / 900 ms against about 0.36 / 2.8 s; morphology
 * 82 / 620 ms against 104 / 836 ms, which is not worth the trip. Every other operation takes the page under 550 ms at
 * 3000 × 2000. The others, and smaller pictures, run in the page.
 */
const NATIVE_FROM_PIXELS = new Map<VisionStep['op'], number>([
    ['median_blur', 500_000],
    ['bilateral', 500_000],
]);

/**
 * The request: a little-endian u32, that many bytes of JSON, then the pixels. (The command also takes the page's Gaussian
 * kernel as f64 values between the two, for the operations that blur with one, `kernel` in the JSON being their number:
 * neither of the two sent here does.)
 */
function requestOf(image: Raster, step: VisionStep): Uint8Array {
    const header = new TextEncoder().encode(JSON.stringify({ width: image.width, height: image.height, channels: image.channels, step, kernel: 0 }));
    const body = new Uint8Array(4 + header.length + image.data.length);
    new DataView(body.buffer).setUint32(0, header.length, true);
    body.set(header, 4);
    body.set(image.data, 4 + header.length);
    return body;
}

const NATIVE_CHANNEL = 'dlway-studio-native'; // host/workerNative.ts
/** How long a worker waits for the frame before running the step itself. */
const ANSWER_WITHIN_MS = 120_000;
let channel: BroadcastChannel | null = null;
const waiting = new Map<string, (answer: { bytes: Uint8Array | null; error?: string }) => void>();
let frameThere: Promise<boolean> | null = null;

function open(): BroadcastChannel {
    if (channel) return channel;
    channel = new BroadcastChannel(NATIVE_CHANNEL);
    channel.onmessage = (event: MessageEvent) => {
        const answer = event.data as { kind?: string; id?: string; bytes: Uint8Array | null; error?: string } | null;
        if (answer?.kind !== 'vision-answer' || !answer.id) return;
        waiting.get(answer.id)?.(answer);
        waiting.delete(answer.id);
    };
    return channel;
}

/** Whether a frame answers on the channel (asked once per worker, within 2 seconds). */
function frameAnswers(): Promise<boolean> {
    frameThere ??= new Promise<boolean>((resolve) => {
        const ping = new BroadcastChannel(NATIVE_CHANNEL);
        const timer = setTimeout(() => {
            ping.close();
            resolve(false);
        }, 2000);
        ping.onmessage = (event: MessageEvent) => {
            if ((event.data as { kind?: string } | null)?.kind !== 'vision-here') return;
            clearTimeout(timer);
            ping.close();
            resolve(true);
        };
        ping.postMessage({ kind: 'vision-where' });
    });
    return frameThere;
}

/** From a worker, which cannot call Tauri: the frame runs the command (host/workerNative.ts). */
function throughTheFrame(body: Uint8Array): Promise<Uint8Array> {
    const channel = open();
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            waiting.delete(id);
            reject(new Error('the frame did not answer'));
        }, ANSWER_WITHIN_MS);
        waiting.set(id, (answer) => {
            clearTimeout(timer);
            if (answer.bytes) resolve(answer.bytes);
            else reject(new Error(answer.error ?? 'the frame could not run it'));
        });
        channel.postMessage({ kind: 'vision', id, body });
    });
}

/** `applyStep`, natively for a large picture. */
export async function applyStepNative(image: Raster, step: VisionStep): Promise<Raster> {
    const from = NATIVE_FROM_PIXELS.get(step.op);
    if (from === undefined || image.width * image.height < from || stepProblem(step) || nativeOff('vision')) return applyStep(image, step);
    const inWindow = typeof window !== 'undefined';
    if (!inWindow && (typeof BroadcastChannel === 'undefined' || !(await frameAnswers()))) return applyStep(image, step);
    try {
        const body = requestOf(image, step);
        const reply = inWindow ? new Uint8Array(await invoke<ArrayBuffer>('analytics_vision_step', body)) : await throughTheFrame(body);
        if (reply.length === 0) return applyStep(image, step);
        const channels = reply[0] as 1 | 4;
        if (reply.length !== 1 + image.width * image.height * channels) throw new Error(`${reply.length - 1} bytes came back for a ${image.width} × ${image.height} picture.`);
        const data = new Uint8ClampedArray(reply.length - 1);
        data.set(reply.subarray(1));
        return { width: image.width, height: image.height, channels, data };
    } catch (error) {
        console.warn(`[DLWAY] the picture step ${step.op} runs in the page: ${error instanceof Error ? error.message : String(error)}`);
        return applyStep(image, step);
    }
}
