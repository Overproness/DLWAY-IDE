import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../store', () => ({ useStore: { getState: () => ({}), setState: () => {} } }));
vi.mock('../../terminal/getTerminalManager', () => ({ getTerminalManager: async () => ({ runInActive: () => {} }) }));
vi.mock('../runFile', () => ({ openPythonView: () => {} }));
vi.mock('../pythonStore', () => ({ usePythonStore: { getState: () => ({ current: null }) } }));

describe('what the Python REPL is sent', () => {
    it('sends one line as it is', async () => {
        const { replInput } = await import('../runSelection');
        expect(replInput('  x = 1  \n')).toBe('x = 1');
    });

    it('sends a block, blank lines and indentation included, as one exec of the exact text', async () => {
        const { replInput } = await import('../runSelection');
        const block = 'def f(x):\n    y = x + 1\n\n    return y * 2\nprint(f(2), "é")';
        const sent = replInput(block);
        expect(sent).not.toContain('\n');
        const encoded = /b64decode\('([^']+)'\)/.exec(sent)![1];
        expect(new TextDecoder().decode(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)))).toBe(block);
    });
});
