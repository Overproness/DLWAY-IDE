// Network access for the Studio without CORS and without secrets in the page: requests go through Rust
// (src-tauri/src/domain/studio/egress.rs), which decides where they may go and adds the secrets named in
// `secretHeaders` from the system keychain. The answer comes back as a real `Response`.
import { Channel, invoke } from '@tauri-apps/api/core';

export interface EgressInit {
    method?: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array | null;
    /** Header name → `bearer:<secret>`, `basic:<secret>` or `raw:<secret>`; Rust fills in the value. */
    secretHeaders?: Record<string, string>;
    /** The server is on this computer (Ollama, a local model server). */
    local?: boolean;
    /** Any public web page (checked for private addresses). */
    publicWeb?: boolean;
    maxBytes?: number;
    timeoutSecs?: number;
    signal?: AbortSignal;
}

type HeadMessage = { status: number; statusText: string; url: string; headers: [string, string][] };

const NO_BODY = new Set([101, 204, 205, 304]);

const isArrayBuffer = (value: unknown): value is ArrayBuffer => Object.prototype.toString.call(value) === '[object ArrayBuffer]';

/** Base64 of bytes, a slice at a time (spreading a large array into one call overflows the stack). */
function base64(bytes: Uint8Array): string {
    let text = '';
    for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    return btoa(text);
}

function toArgs(url: string, init: EgressInit) {
    const body = init.body;
    return {
        method: init.method ?? 'GET',
        url,
        headers: Object.entries(init.headers ?? {}),
        body: typeof body === 'string' ? body : undefined,
        bodyBase64: body instanceof Uint8Array ? base64(body) : undefined,
        secretHeaders: Object.entries(init.secretHeaders ?? {}),
        local: init.local ?? false,
        publicWeb: init.publicWeb ?? false,
        maxBytes: init.maxBytes,
        timeoutSecs: init.timeoutSecs,
    };
}

const message = (error: unknown) => (typeof error === 'string' ? error : error instanceof Error ? error.message : String(error));

/** Like `fetch`, through Rust. The body streams: it can be read as it arrives. */
export function egressFetch(url: string, init: EgressInit = {}): Promise<Response> {
    return new Promise<Response>((resolve, reject) => {
        let controller!: ReadableStreamDefaultController<Uint8Array>;
        let open = true;
        let headReceived = false;
        const body = new ReadableStream<Uint8Array>({
            start(c) {
                controller = c;
            },
            cancel() {
                open = false;
            },
        });
        const channel = new Channel<ArrayBuffer | HeadMessage | { done: true }>();
        channel.onmessage = (data) => {
            if (!open) return;
            // Not `instanceof ArrayBuffer`: the message comes from the IDE window, which has its own ArrayBuffer.
            if (isArrayBuffer(data)) {
                controller.enqueue(new Uint8Array(data));
            } else if ('done' in data) {
                controller.close();
                open = false;
            } else {
                headReceived = true;
                resolve(new Response(NO_BODY.has(data.status) ? null : body, { status: data.status, statusText: data.statusText, headers: new Headers(data.headers) }));
            }
        };
        init.signal?.addEventListener('abort', () => {
            open = false;
            if (!headReceived) reject(new DOMException('The request was cancelled.', 'AbortError'));
            else controller.error(new DOMException('The request was cancelled.', 'AbortError'));
        });
        invoke('egress_stream', { args: toArgs(url, init), channel }).then(
            () => {
                // Not the end of the body: the command can return before the channel's messages arrive (large chunks
                // are fetched separately). The body ends with the `{done: true}` message, sent after the last chunk.
                setTimeout(() => {
                    if (!headReceived && open) {
                        reject(new Error('The server sent no answer.'));
                        open = false;
                    }
                }, 10_000);
            },
            (error: unknown) => {
                if (!headReceived) reject(new Error(message(error)));
                else if (open) controller.error(new Error(message(error)));
                open = false;
            },
        );
    });
}

export const egressAllowHost = (name: string) => invoke<void>('egress_allow_host', { name });

export interface DownloadProgress {
    done: number;
    total: number | null;
}

/** Downloads straight to a file in the project (resumable). Returns the SHA-256 and size. */
export async function egressDownload(
    url: string,
    dest: string,
    init: EgressInit & { id: string; resume?: boolean; onProgress?: (progress: DownloadProgress) => void },
): Promise<{ sha256: string; size: number }> {
    const progress = new Channel<DownloadProgress>();
    progress.onmessage = (p) => init.onProgress?.(p);
    init.signal?.addEventListener('abort', () => void invoke('egress_cancel', { id: init.id }));
    try {
        return await invoke('egress_download', { id: init.id, args: toArgs(url, init), dest, resume: init.resume ?? false, progress });
    } catch (error) {
        throw new Error(message(error));
    }
}

/** Secrets: the page can save, test for and delete one, never read it back. */
export const secrets = {
    set: (name: string, value: string) => invoke<void>('secret_set', { name, value }),
    has: (name: string) => invoke<boolean>('secret_has', { name }),
    delete: (name: string) => invoke<void>('secret_delete', { name }),
};
