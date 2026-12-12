// A notebook's Python (kernelSession.ts) as the shared notebook editor sees it.
import { fromCodePoints, toCodePoints, type KernelStatus, type NotebookKernel as EditorKernel } from '../../studio/vendor/lib/notebook/kernel';
import type { NotebookKernel } from './kernelSession';

const STATUS: Record<NotebookKernel['state'], KernelStatus> = { disconnected: 'off', starting: 'starting', idle: 'idle', busy: 'busy', dead: 'dead' };

export function editorKernel(session: NotebookKernel): EditorKernel {
    return {
        async run(code, onMessage) {
            if (session.state === 'disconnected' || session.state === 'dead') await session.start();
            await session.run(code, { onMessage });
        },
        async complete(code, cursor) {
            if (session.state !== 'idle') return null;
            const reply = await session.complete(code, toCodePoints(code, cursor));
            if (!reply || !Array.isArray(reply.matches)) return null;
            const types = (reply.metadata as { types?: string[] } | undefined)?.types;
            return { matches: reply.matches as string[], types, start: fromCodePoints(code, Number(reply.cursor_start)), end: fromCodePoints(code, Number(reply.cursor_end)) };
        },
        interrupt: () => session.interrupt(),
        restart: () => session.restart(),
        status: () => STATUS[session.state],
        label: () => session.displayName || 'This computer',
        subscribe: (listener) => session.subscribe(listener),
    };
}
