import { beforeEach, describe, expect, it, vi } from 'vitest';

const queue: unknown[] = [];
vi.mock('@tauri-apps/api/core', () => ({
    invoke: vi.fn(async (command: string) => (command === 'ai_tool_requests_drain' ? queue.splice(0) : undefined)),
}));

import { drainWindowTools, runWindowTool, type WindowToolDeps, type WindowToolRequest } from '../windowTools';

function deps(approve = true) {
    const answers: Record<string, string> = {};
    const d: WindowToolDeps & { answers: typeof answers } = {
        answers,
        run: vi.fn(async (name: string, args: Record<string, unknown>) => `${name} ran with ${JSON.stringify(args)}`),
        ask: vi.fn(async () => approve),
        answer: vi.fn(async (callId: string, result: string) => {
            answers[callId] = result;
        }),
        activity: vi.fn(),
        notRun: vi.fn(),
    };
    return d;
}

const request = (over: Partial<WindowToolRequest> = {}): WindowToolRequest => ({
    callId: 'c1',
    name: 'dlway_inventory',
    arguments: { kind: 'dataset' },
    level: null,
    readOnly: false,
    ...over,
});

describe('tools the agent loop runs in the window', () => {
    beforeEach(() => {
        queue.length = 0;
    });

    it('runs a tool that only reads without asking, and answers the loop', async () => {
        const d = deps();
        await runWindowTool(request(), d);
        expect(d.ask).not.toHaveBeenCalled();
        expect(d.answers.c1).toBe('dlway_inventory ran with {"kind":"dataset"}');
    });

    it('asks before a tool that changes things, and tells the model when the person says no', async () => {
        const yes = deps(true);
        await runWindowTool(request({ name: 'bash', arguments: { command: 'ls' }, level: 'dangerous' }), yes);
        expect(yes.ask).toHaveBeenCalledWith('bash', { command: 'ls' }, 'dangerous');
        expect(yes.run).toHaveBeenCalled();
        const no = deps(false);
        await runWindowTool(request({ callId: 'c2', name: 'file_write', level: 'caution' }), no);
        expect(no.run).not.toHaveBeenCalled();
        expect(no.answers.c2).toContain('declined file_write');
        expect(no.notRun).toHaveBeenCalledWith('file_write', { kind: 'dataset' }, 'c2', 'Declined');
    });

    it('refuses tools that change things in a mode that only reads', async () => {
        const d = deps();
        await runWindowTool(request({ callId: 'c3', name: 'bash', level: 'dangerous', readOnly: true }), d);
        expect(d.ask).not.toHaveBeenCalled();
        expect(d.run).not.toHaveBeenCalled();
        expect(d.answers.c3).toContain('this mode only reads');
    });

    it('answers with the error when the tool throws', async () => {
        const d = deps();
        d.run = vi.fn(async () => {
            throw new Error('no project open');
        });
        await runWindowTool(request({ callId: 'c4' }), d);
        expect(d.answers.c4).toBe('Tool execution error: no project open');
    });

    it('drains the queue and starts each request once', async () => {
        const d = deps();
        queue.push(request({ callId: 'a' }), request({ callId: 'b' }));
        expect(await drainWindowTools(d)).toBe(2);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(Object.keys(d.answers).sort()).toEqual(['a', 'b']);
        expect(await drainWindowTools(d)).toBe(0);
    });
});
