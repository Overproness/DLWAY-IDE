// The Studio starts "Pyodide workers" (public/pyodide-worker.js) for Python in data parsing, PrepFlow
// steps, tuning sessions and pipeline code steps, and talks to them with a small set of messages. On the
// desktop the same messages are answered by a kernel running in the project's own Python, so the web code
// is unchanged. `new Worker(".../pyodide-worker.js")` returns this object instead of a real worker.
import { KernelClient, PythonNeededError, installableNames } from './kernelClient';
import { fsx, joinPath } from '../fs';
import { pyenv } from '../../../../infrastructure/pyenv/api';

type Message = { type: string; id?: number | string; [key: string]: unknown };

interface Snippets {
    parseDataset: string;
    packages: Record<string, string[]>;
}

let snippets: Promise<Snippets> | null = null;

/** The dataset-parsing Python and its package lists are the web worker's own; read them from its script. */
function loadSnippets(): Promise<Snippets> {
    snippets ??= fetch('/pyodide-worker.js')
        .then((response) => response.text())
        .then((source) => {
            const parse = /const PARSE_DATASET_PY = `([\s\S]*?)`;/.exec(source);
            const table = /const PARSE_DATASET_PACKAGES = \{([\s\S]*?)\};/.exec(source);
            if (!parse || !table) throw new Error('The data-format helper could not be found.');
            const packages: Record<string, string[]> = {};
            for (const [, format, list] of table[1].matchAll(/(\w+):\s*\[([^\]]*)\]/g)) {
                packages[format] = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
            }
            return { parseDataset: parse[1], packages };
        });
    return snippets;
}

const PYPI_NAME: Record<string, string> = { pandas: 'pandas', scipy: 'scipy', pyarrow: 'pyarrow' };

export class DesktopPythonWorker extends EventTarget {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    onmessageerror: ((event: MessageEvent) => void) | null = null;
    private kernel = new KernelClient();
    private stopped = false;

    constructor() {
        super();
        this.kernel.onMessage((message) => this.forward(message));
        this.kernel
            .start()
            .then(() => this.post({ type: 'ready' }))
            .catch((error: unknown) => this.post({ type: 'init-error', text: error instanceof Error ? error.message : String(error) }));
    }

    private post(data: Message) {
        if (this.stopped) return;
        const event = new MessageEvent('message', { data });
        this.onmessage?.(event);
        this.dispatchEvent(event);
    }

    /** What the kernel says, in the web worker's words. `ready` is posted once by the constructor. */
    private forward(message: Message) {
        switch (message.type) {
            case 'ready':
            case 'log':
            case 'missing-result':
            case 'find-result':
                return;
            case 'exit':
                if (!this.stopped) this.post({ type: 'error', text: 'Python stopped unexpectedly.' });
                return;
            default:
                this.post(message);
        }
    }

    postMessage(data: Message): void {
        void this.handle(data).catch((error: unknown) => {
            const text = error instanceof Error ? error.message : String(error);
            if (data.type === 'parse-dataset') this.post({ type: 'parse-dataset-error', id: data.id, message: text });
            else if (data.type === 'check-syntax') this.post({ type: 'syntax-check-result', id: data.id, error: null });
            else if (data.type === 'install') {
                this.post({ type: 'error', text, id: data.id });
                this.post({ type: 'install-done', id: data.id, installed: [] });
            } else {
                this.post({ type: 'error', text, id: data.id });
                this.post({ type: 'done', id: data.id });
            }
        });
    }

    private async handle(data: Message): Promise<void> {
        switch (data.type) {
            case 'run': {
                await this.kernel.start();
                if (data.loadPackages) {
                    const left = await this.kernel.ensureImports(String(data.code ?? ''), (text) => this.post({ type: 'output', text, id: data.id }));
                    if (left.length) this.post({ type: 'output', text: `Not installed here: ${left.join(', ')}. Install what the code needs in DLWAY → Python.`, id: data.id });
                }
                await this.kernel.send({ type: 'run', id: data.id, code: data.code, captureVar: data.captureVar, dataIn: data.dataIn, dataInName: data.dataInName });
                return;
            }
            case 'interrupt':
                this.kernel.interrupt();
                return;
            case 'check-syntax':
                await this.kernel.send({ type: 'check-syntax', id: data.id, code: data.code });
                return;
            case 'install': {
                const names = Array.isArray(data.packages) ? (data.packages as string[]) : String(data.code ?? '').split(/\r?\n/).map((p) => p.trim()).filter(Boolean);
                if (!names.length) return void this.post({ type: 'install-done', id: data.id, installed: [] });
                this.post({ type: 'output', text: `Installing ${names.join(', ')}…`, id: data.id });
                const { currentFolder } = await import('../../host/project');
                await pyenv.install(`worker-${data.id}`, { root: currentFolder() }, names);
                this.post({ type: 'install-done', id: data.id, installed: names });
                return;
            }
            case 'parse-dataset':
                return this.parseDataset(data);
            default:
                return;
        }
    }

    private async parseDataset(data: Message): Promise<void> {
        const format = String(data.formatId);
        const { parseDataset, packages } = await loadSnippets();
        const needed = packages[format];
        if (!needed) throw new Error(`Unsupported dataset format: "${format}"`);
        await this.kernel.start();
        const missing = await this.kernel.ask<Message & { installed: Record<string, boolean> }>({ type: 'find', names: needed }, 'find-result');
        const absent = needed.filter((name) => !missing.installed[name]);
        if (absent.length) {
            this.post({ type: 'output', id: data.id, text: `Installing Python packages: ${absent.join(', ')}...` });
            const { currentFolder } = await import('../../host/project');
            const { install } = installableNames(absent);
            await pyenv.install(`worker-${data.id}`, { root: currentFolder() }, install.length ? install : absent.map((n) => PYPI_NAME[n] ?? n));
        }
        // The kernel reads the file from disk, so the bytes are written to a temporary file first.
        const { currentFolder } = await import('../../host/project');
        const root = currentFolder();
        if (!root) throw new PythonNeededError('Open a folder first.');
        const folder = joinPath(root, '.dlway/cache/parse');
        await fsx.mkdir(folder);
        const safe = String(data.fileName ?? 'data').replace(/[^\w.-]/g, '_');
        const path = joinPath(folder, `${String(data.id)}-${safe}`);
        const session = await fsx.writeOpen(path, false);
        try {
            await fsx.write(session, 0, new Uint8Array(data.buffer as ArrayBuffer));
            await fsx.writeClose(session);
        } catch (error) {
            await fsx.writeAbort(session);
            throw error;
        }
        try {
            await this.kernel.send({ type: 'parse-dataset', id: data.id, formatId: format, path, source: parseDataset });
            await new Promise<void>((resolve) => {
                const stop = this.kernel.onMessage((m) => {
                    if (m.id === data.id && (m.type === 'parse-dataset-result' || m.type === 'parse-dataset-error')) {
                        stop();
                        resolve();
                    }
                });
            });
        } finally {
            await fsx.remove(path, false).catch(() => {});
        }
    }

    terminate(): void {
        this.stopped = true;
        this.kernel.stop();
    }

    addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
        super.addEventListener(type, listener, options);
    }
}

const isPythonWorker = (url: string | URL) => /\/pyodide-worker\.js(\?|$)/.test(String(url));

/** Makes `new Worker("/pyodide-worker.js")` return the desktop's Python worker. Call once, before the Studio loads. */
export function installPythonWorker(): void {
    const NativeWorker = window.Worker;
    const Wrapped = function (this: unknown, url: string | URL, options?: WorkerOptions) {
        return isPythonWorker(url) ? new DesktopPythonWorker() : new NativeWorker(url, options);
    } as unknown as typeof Worker;
    Wrapped.prototype = NativeWorker.prototype;
    window.Worker = Wrapped;
}
