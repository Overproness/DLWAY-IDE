// A notebook's kernel (docs/native-port/15 item 5): the project's Python through DLWAY's local Jupyter server
// (src-tauri/src/domain/pyenv/jupyter.rs, the same server the Studio uses as "This computer"). One kernel per open
// notebook; variables persist between cells; Interrupt and Restart as in Jupyter.
import { pyenv } from '../../infrastructure/pyenv/api';

export interface RunHandlers {
    onMessage(msgType: string, content: Record<string, unknown>): void;
}

export type KernelState = 'starting' | 'idle' | 'busy' | 'dead' | 'disconnected';

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

export class NotebookKernel {
    private url = '';
    private token = '';
    private kernelId = '';
    private socket: WebSocket | null = null;
    private pending = new Map<string, { handlers: RunHandlers; done: () => void }>();
    private session = newId();
    displayName = '';
    state: KernelState = 'disconnected';
    onState: (state: KernelState) => void = () => {};

    private root: string;

    constructor(root: string) {
        this.root = root;
    }

    private api(path: string, init: RequestInit = {}) {
        return fetch(`${this.url}${path}`, { ...init, headers: { Authorization: `token ${this.token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
    }

    private setState(state: KernelState) {
        this.state = state;
        this.onState(state);
    }

    async start(): Promise<void> {
        this.setState('starting');
        const info = await pyenv.jupyterStart(this.root);
        this.url = info.url;
        this.token = info.token;
        this.displayName = info.displayName;
        const created = await this.api('/api/kernels', { method: 'POST', body: JSON.stringify({ name: 'python3' }) });
        if (!created.ok) throw new Error(`Python could not start (${created.status}).`);
        this.kernelId = ((await created.json()) as { id: string }).id;
        await this.connect();
    }

    private connect(): Promise<void> {
        return new Promise((resolve, reject) => {
            const ws = new WebSocket(`${this.url.replace(/^http/, 'ws')}/api/kernels/${this.kernelId}/channels?session_id=${this.session}&token=${encodeURIComponent(this.token)}`);
            this.socket = ws;
            ws.onopen = () => {
                this.setState('idle');
                resolve();
            };
            ws.onerror = () => reject(new Error('Could not connect to Python.'));
            ws.onclose = () => {
                if (this.socket === ws) {
                    this.socket = null;
                    this.setState('disconnected');
                    for (const run of this.pending.values()) run.done();
                    this.pending.clear();
                }
            };
            ws.onmessage = (event) => {
                let message: { header?: { msg_type?: string }; parent_header?: { msg_id?: string }; content?: Record<string, unknown> };
                try {
                    message = JSON.parse(String(event.data));
                } catch {
                    return;
                }
                const type = message.header?.msg_type ?? '';
                const content = message.content ?? {};
                if (type === 'status') {
                    const state = String(content.execution_state ?? '');
                    if (state === 'busy' || state === 'idle' || state === 'dead') this.setState(state);
                }
                const run = this.pending.get(message.parent_header?.msg_id ?? '');
                if (!run) return;
                run.handlers.onMessage(type, content);
                if (type === 'status' && content.execution_state === 'idle') {
                    this.pending.delete(message.parent_header!.msg_id!);
                    run.done();
                }
            };
        });
    }

    /** Runs code; resolves when the kernel is idle again. */
    run(code: string, handlers: RunHandlers): Promise<void> {
        const socket = this.socket;
        if (!socket || socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Python is not connected.'));
        const msgId = newId();
        return new Promise((resolve) => {
            this.pending.set(msgId, { handlers, done: resolve });
            socket.send(
                JSON.stringify({
                    channel: 'shell',
                    header: { msg_id: msgId, msg_type: 'execute_request', session: this.session, username: 'dlway', date: new Date().toISOString(), version: '5.3' },
                    parent_header: {},
                    metadata: {},
                    content: { code, silent: false, store_history: true, user_expressions: {}, allow_stdin: false, stop_on_error: true },
                }),
            );
        });
    }

    async interrupt(): Promise<void> {
        if (this.kernelId) await this.api(`/api/kernels/${this.kernelId}/interrupt`, { method: 'POST' });
    }

    async restart(): Promise<void> {
        if (!this.kernelId) return;
        await this.api(`/api/kernels/${this.kernelId}/restart`, { method: 'POST' });
        this.setState('idle');
    }

    async shutdown(): Promise<void> {
        const socket = this.socket;
        this.socket = null;
        socket?.close();
        if (this.kernelId) await this.api(`/api/kernels/${this.kernelId}`, { method: 'DELETE' }).catch(() => {});
        this.kernelId = '';
        this.setState('disconnected');
    }
}
