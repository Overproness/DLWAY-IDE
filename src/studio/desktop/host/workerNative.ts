// Native work for the Studio's workers (docs/native-port/17 step A5). PrepFlow runs its picture steps in its
// preprocessing worker, which cannot call Tauri; the worker posts the request on a BroadcastChannel and the frame
// runs it and posts the answer back (overrides/lib/desktop/visionKernels.ts).
import { invoke } from '@tauri-apps/api/core';

export const NATIVE_CHANNEL = 'dlway-studio-native';

export interface NativeAsk {
    kind: 'vision';
    id: string;
    body: Uint8Array;
}

export interface NativeAnswer {
    kind: 'vision-answer';
    id: string;
    /** The command's answer, or null when it failed (`error`). */
    bytes: Uint8Array | null;
    error?: string;
}

/** Answers the workers. Returns the function that stops it. */
export function answerWorkersNatively(): () => void {
    if (typeof BroadcastChannel === 'undefined') return () => {};
    const channel = new BroadcastChannel(NATIVE_CHANNEL);
    channel.onmessage = (event: MessageEvent) => {
        const ask = event.data as Partial<NativeAsk> | { kind: 'vision-where' } | null;
        if (ask?.kind === 'vision-where') {
            channel.postMessage({ kind: 'vision-here' });
            return;
        }
        if (ask?.kind !== 'vision' || typeof ask.id !== 'string' || !(ask.body instanceof Uint8Array)) return;
        const id = ask.id;
        invoke<ArrayBuffer>('analytics_vision_step', ask.body).then(
            (reply) => channel.postMessage({ kind: 'vision-answer', id, bytes: new Uint8Array(reply) } satisfies NativeAnswer),
            (error) => channel.postMessage({ kind: 'vision-answer', id, bytes: null, error: String(error) } satisfies NativeAnswer),
        );
    };
    return () => channel.close();
}
