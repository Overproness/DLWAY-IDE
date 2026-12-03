import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
let emit: (payload: any) => void = () => {};
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: any[]) => invoke(...args) }));
vi.mock('@tauri-apps/api/event', () => ({
    listen: async (_: string, handler: (e: { payload: any }) => void) => {
        emit = (payload) => handler({ payload });
        return () => {};
    },
}));

import { openCodeAccess, openCodePrompt, runOpenCodeTurn } from '../openCodeBackend';
import { AGENT_BACKENDS, loadAgentBackend } from '../../../domain/agent/agentBackend';

function fakeStore(messages: { role: string; content: string }[], thread = 't1') {
    const state: any = {
        agentMessages: messages,
        activeAgentThreadId: thread,
        activeRoot: '/project',
        agentMode: 'Harness',
        isYoloMode: true,
        thinking: false,
        addAgentMessage: (role: string, content: string) => state.agentMessages.push({ role, content }),
        updateLastAgentMessage: (content: string) => { state.agentMessages.at(-1).content = content; },
        setIsAgentThinking: (v: boolean) => { state.thinking = v; },
    };
    return { getState: () => state };
}

/** Answers `opencode_status` and `opencode_run`; returns the arguments of each run. */
function backend(run: () => Promise<any> | any) {
    const runs: any[] = [];
    invoke.mockImplementation(async (command: string, args: any) => {
        if (command === 'opencode_status') return { available: true, version: '1.19.6' };
        runs.push(args);
        return run();
    });
    return runs;
}

// Braces matter: a function returned from beforeEach would be run as its cleanup.
beforeEach(() => { invoke.mockReset(); });

describe('agent backend choice', () => {
    it('defaults to the built-in agent', () => {
        expect(AGENT_BACKENDS[0]).toBe('sentient');
        for (const saved of [null, undefined, '', 'gone']) expect(loadAgentBackend(saved)).toBe('sentient');
        expect(loadAgentBackend('claurst')).toBe('claurst');
        expect(loadAgentBackend('opencode')).toBe('opencode');
    });
});

describe('openCodeAccess', () => {
    const access = (state: object, prompt = 'do it') => openCodeAccess(state, prompt);

    it('answers only in Chat, reads while planning', () => {
        expect(access({ agentMode: 'Chat', isYoloMode: true })).toBe('none');
        expect(access({ agentMode: 'Planning', isYoloMode: true })).toBe('read');
        expect(access({ agentMode: 'Agent', isPlanMode: true, isYoloMode: true })).toBe('read');
        expect(access({ agentMode: 'custom:r', customModes: [{ id: 'r', label: 'R', readOnly: true }], isYoloMode: true })).toBe('read');
    });

    it('runs commands only with auto-approve', () => {
        expect(access({ agentMode: 'Harness', isYoloMode: true })).toBe('full');
        expect(access({ agentMode: 'Harness', isYoloMode: false })).toBe('edit');
        expect(access({ agentMode: 'Agent', isPlanMode: true, isYoloMode: true }, '[PROCEED] go')).toBe('full');
    });
});

describe('openCodePrompt', () => {
    it('keeps attached files, selections and outlines', () => {
        const prompt = openCodePrompt('explain', [
            { name: 'a.py', path: '/project/a.py', gist: 'a.py: 300 lines.\nOutline:', data: 'print(1)' },
            { name: 'sel', gist: 'selected code' },
            { name: 'shot.png', data: 'data:image/png;base64,AAAA' },
            { name: 'n.txt', data: `data:text/plain;base64,${btoa('from a data url')}` },
        ]);
        expect(prompt.startsWith('explain\n\n### Attached: a.py (/project/a.py)\na.py: 300 lines.')).toBe(true);
        expect(prompt).toContain('print(1)');
        expect(prompt).toContain('selected code');
        expect(prompt).toContain('shot.png. Its contents could not be passed');
        expect(prompt).toContain('from a data url');
        expect(prompt).not.toContain('base64');
    });

    it('is the prompt itself without attachments', () => {
        expect(openCodePrompt('hi', [])).toBe('hi');
    });
});

describe('runOpenCodeTurn', () => {
    it('fills the reply the chat panel prepared, and continues the session on the next turn', async () => {
        const store = fakeStore([{ role: 'user', content: 'hi' }, { role: 'assistant', content: '' }]);
        const runs = backend(() => {
            emit({ kind: 'progress', sessionId: 'ses_1' });
            emit({ kind: 'text', text: 'Looking.', sessionId: 'ses_1' });
            emit({ kind: 'tool', tool: 'bash', title: 'ls `x`', failed: false, sessionId: 'ses_1' });
            return { text: 'Looking.', sessionId: 'ses_1' };
        });

        await runOpenCodeTurn('hi', [], store);

        const state = store.getState();
        expect(state.agentMessages).toHaveLength(2);
        expect(state.agentMessages[1].content).toBe("Looking.\n\n_⚙ bash: `ls 'x'`_");
        expect(state.thinking).toBe(false);
        expect(runs[0]).toMatchObject({ sessionId: null, access: 'full', prompt: 'hi' });

        state.agentMessages.push({ role: 'user', content: 'more' }, { role: 'assistant', content: '' });
        await runOpenCodeTurn('more', [], store);
        expect(runs[1].sessionId).toBe('ses_1');
    });

    it('starts over after the conversation is cleared', async () => {
        const runs = backend(() => ({ text: 'ok', sessionId: 'ses_2' }));
        const store = fakeStore([{ role: 'user', content: 'a' }, { role: 'assistant', content: '' }], 't2');
        await runOpenCodeTurn('a', [], store);
        store.getState().agentMessages = [{ role: 'user', content: 'b' }, { role: 'assistant', content: '' }];
        await runOpenCodeTurn('b', [], store);
        expect(runs[1].sessionId).toBeNull();
    });

    it('adds the messages itself when the caller did not', async () => {
        backend(() => ({ text: 'ok', sessionId: null }));
        const store = fakeStore([], 't3');
        await runOpenCodeTurn('go', [], store);
        expect(store.getState().agentMessages).toEqual([{ role: 'user', content: 'go' }, { role: 'assistant', content: 'ok' }]);
    });

    it('says when the user stopped it, and keeps what had arrived', async () => {
        backend(() => {
            emit({ kind: 'text', text: 'Half an answer', sessionId: 'ses_3' });
            throw 'stopped-by-user';
        });
        const store = fakeStore([], 't4');
        await runOpenCodeTurn('go', [], store);
        expect(store.getState().agentMessages.at(-1).content).toBe('Half an answer\n\n⏹ **Stopped by user.**');
    });

    it('shows why it is unavailable without starting a run', async () => {
        invoke.mockImplementation(async () => ({ available: false, reason: 'OpenCode is not installed.' }));
        const { openCodeStatus } = await import('../openCodeBackend');
        await openCodeStatus(true);
        const store = fakeStore([], 't5');
        await runOpenCodeTurn('go', [], store);
        expect(store.getState().agentMessages.at(-1).content).toBe('❌ **OpenCode:** OpenCode is not installed.');
        expect(invoke.mock.calls.every(([command]) => command === 'opencode_status')).toBe(true);
    });
});
