// A Python kernel (src-tauri/src/domain/pyenv/kernel.py) for the Studio: started in the project's environment,
// spoken to in JSON messages. The code runner and the Pyodide-compatible worker both use it.
import { pyenv, sendToKernel, startKernel, stopKernel, withJob, type JobLine, type KernelMessage } from '../../../../infrastructure/pyenv/api';
import { hostIde } from '../../bridge';
import { currentFolder } from '../../host/project';

export class PythonNeededError extends Error {
    constructor(reason = 'No Python is set up for this project.') {
        super(`${reason} Choose or create an environment in DLWAY → Python, then run again.`);
        this.name = 'PythonNeededError';
    }
}

/** Libraries the Studio installs by itself when code imports them. Anything else is the person's call (a name that is not on this list may be their own module). */
const AUTO_INSTALL: Record<string, string> = {
    numpy: 'numpy',
    pandas: 'pandas',
    scipy: 'scipy',
    sklearn: 'scikit-learn',
    matplotlib: 'matplotlib',
    seaborn: 'seaborn',
    pyarrow: 'pyarrow',
    duckdb: 'duckdb',
    openpyxl: 'openpyxl',
    xlrd: 'xlrd',
    statsmodels: 'statsmodels',
    h5py: 'h5py',
    netCDF4: 'netCDF4',
    tables: 'tables',
    PIL: 'pillow',
    onnx: 'onnx',
    onnxruntime: 'onnxruntime',
    safetensors: 'safetensors',
    xgboost: 'xgboost',
    lightgbm: 'lightgbm',
    optuna: 'optuna',
    joblib: 'joblib',
    tqdm: 'tqdm',
    yaml: 'pyyaml',
    requests: 'requests',
};

export const installableNames = (modules: string[]): { install: string[]; unknown: string[] } => ({
    install: [...new Set(modules.filter((m) => AUTO_INSTALL[m]).map((m) => AUTO_INSTALL[m]))],
    unknown: modules.filter((m) => !AUTO_INSTALL[m]),
});

export type KernelListener = (message: KernelMessage) => void;

export class KernelClient {
    readonly id = `studio-${Math.random().toString(36).slice(2, 10)}`;
    private listeners = new Set<KernelListener>();
    private started: Promise<void> | null = null;
    private nextId = 1;
    exited = false;

    onMessage(listener: KernelListener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Starts the kernel in the project's Python; resolves when it says it is ready. */
    start(): Promise<void> {
        this.started ??= this.begin();
        return this.started;
    }

    private async begin(): Promise<void> {
        const root = currentFolder() ?? hostIde()?.getWorkspaceRoot() ?? null;
        if (!root) throw new Error('Open a folder first: Python runs inside a project.');
        const env = await pyenv.current(root);
        if (!env) {
            hostIde()?.requestPython();
            throw new PythonNeededError();
        }
        const ready = new Promise<void>((resolve, reject) => {
            const stop = this.onMessage((message) => {
                if (message.type === 'ready') {
                    stop();
                    resolve();
                } else if (message.type === 'exit') {
                    stop();
                    reject(new Error('Python stopped while starting. Check the environment in DLWAY → Python.'));
                }
            });
            setTimeout(() => {
                stop();
                reject(new Error('Python did not start in time.'));
            }, 90_000);
        });
        await startKernel(root, this.id, (message) => this.dispatch(message), env.python);
        await ready;
    }

    private dispatch(message: KernelMessage) {
        if (message.type === 'exit') this.exited = true;
        for (const listener of [...this.listeners]) listener(message);
    }

    newRequestId(): number {
        return this.nextId++;
    }

    async send(message: Record<string, unknown>): Promise<void> {
        await this.start();
        await sendToKernel(this.id, message);
    }

    /** Sends a request that has one answer of `replyType` carrying the same id. */
    async ask<T = KernelMessage>(message: Record<string, unknown>, replyType: string): Promise<T> {
        const id = this.newRequestId();
        const reply = new Promise<T>((resolve, reject) => {
            const stop = this.onMessage((m) => {
                if (m.type === replyType && m.id === id) {
                    stop();
                    resolve(m as T);
                } else if (m.type === 'exit') {
                    stop();
                    reject(new Error('Python stopped.'));
                }
            });
        });
        await this.send({ ...message, id });
        return reply;
    }

    interrupt(): void {
        if (this.started && !this.exited) void sendToKernel(this.id, { type: 'interrupt' }).catch(() => {});
    }

    stop(): void {
        if (this.started) void stopKernel(this.id).catch(() => {});
        this.listeners.clear();
        this.exited = true;
    }

    /** Installs the well-known libraries `code` imports that the environment lacks; reports to `onLine`. Returns what was left alone. */
    async ensureImports(code: string, onLine: (text: string) => void): Promise<string[]> {
        const { missing } = await this.ask<KernelMessage & { missing: string[] }>({ type: 'missing', code }, 'missing-result');
        if (!missing.length) return [];
        const { install, unknown } = installableNames(missing);
        if (install.length) {
            const root = currentFolder();
            onLine(`Installing ${install.join(', ')} into the project's Python…`);
            await withJob('studio-install', (jobId) => pyenv.install(jobId, { root }, install), (line: JobLine) => line.stream !== 'stderr' && onLine(line.text));
        }
        return unknown;
    }
}
