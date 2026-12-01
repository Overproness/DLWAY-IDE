import { describe, expect, it } from 'vitest';
import { expandSlashCommand } from '../slashCommands';
import { applySuggestion, buildSuggestions, findTriggerToken } from '../mentions';
import { looksLikeToolPayload, parseFenceInfo } from '../codeFence';
import { resolveMode } from '../chatModes';
import {
    deriveTitle, formatClock, formatTokens, isActiveModel, isTranscriptMessage,
    modelValue, shortModelLabel, splitModelId, toEpochMs,
} from '../chatFormat';

describe('expandSlashCommand', () => {
    it('passes plain prompts through', () => {
        expect(expandSlashCommand('  hello there ')).toEqual({ kind: 'prompt', prompt: 'hello there' });
    });

    it('rewrites prompt commands with their argument', () => {
        const r = expandSlashCommand('/test src/a.ts');
        expect(r.kind).toBe('prompt');
        expect(r.kind === 'prompt' && r.prompt).toContain('Generate unit tests');
        expect(r.kind === 'prompt' && r.prompt).toContain('src/a.ts');
    });

    it('uses the active language for /generate', () => {
        const r = expandSlashCommand('/generate a parser', 'rust');
        expect(r.kind === 'prompt' && r.prompt).toBe('Generate a parser in rust. Use file_write or apply_from_chat to save the result.');
    });

    it('recognizes panel and background commands', () => {
        expect(expandSlashCommand('/new')).toEqual({ kind: 'panel', command: 'new' });
        expect(expandSlashCommand('/CLEAR')).toEqual({ kind: 'panel', command: 'clear' });
        expect(expandSlashCommand('/bg scan deps')).toEqual({ kind: 'background', prompt: 'scan deps' });
        expect(expandSlashCommand('/bg')).toEqual({ kind: 'prompt', prompt: '/bg' });
    });

    it('leaves unknown commands untouched', () => {
        expect(expandSlashCommand('/frobnicate x')).toEqual({ kind: 'prompt', prompt: '/frobnicate x' });
    });
});

describe('mentions', () => {
    const files = [
        { name: 'App.tsx', path: '/w/src/App.tsx' },
        { name: 'agent.ts', path: '/w/src/agent.ts' },
        { name: 'MyApp.css', path: '/w/src/MyApp.css' },
    ];

    it('finds an @ token at the caret', () => {
        const t = findTriggerToken('look at @ap', 11);
        expect(t).toEqual({ trigger: '@', query: 'ap', start: 8, end: 11 });
    });

    it('only treats / as a command at the start of the message', () => {
        expect(findTriggerToken('/te', 3)?.trigger).toBe('/');
        expect(findTriggerToken('use a/b', 7)).toBeNull();
        expect(findTriggerToken('please /te', 10)).toBeNull();
    });

    it('ranks prefix file matches before substring matches', () => {
        const t = findTriggerToken('@app', 4)!;
        const s = buildSuggestions(t, files, '/w');
        const fileLabels = s.filter((x) => x.kind === 'file').map((x) => x.label);
        expect(fileLabels).toEqual(['App.tsx', 'MyApp.css']);
        expect(s.find((x) => x.label === 'App.tsx')?.detail).toBe('src/App.tsx');
    });

    it('offers context sources by prefix', () => {
        const t = findTriggerToken('@co', 3)!;
        expect(buildSuggestions(t, [], null).map((s) => s.label)).toEqual(['@codebase']);
    });

    it('applies a suggestion in place of the token', () => {
        const text = 'check @ap please';
        const t = findTriggerToken(text, 9)!;
        const s = buildSuggestions(t, files, '/w').find((x) => x.label === 'App.tsx')!;
        expect(applySuggestion(text, t, s)).toEqual({ text: 'check @App.tsx please', caret: 15 });
    });
});

describe('parseFenceInfo', () => {
    it('handles the supported path forms', () => {
        expect(parseFenceInfo('tsx:src/Foo.tsx')).toEqual({ lang: 'tsx', path: 'src/Foo.tsx' });
        expect(parseFenceInfo('ts src/foo.ts')).toEqual({ lang: 'ts', path: 'src/foo.ts' });
        expect(parseFenceInfo('ts file=src/foo.ts')).toEqual({ lang: 'ts', path: 'src/foo.ts' });
        expect(parseFenceInfo('python')).toEqual({ lang: 'python', path: null });
        expect(parseFenceInfo('')).toEqual({ lang: '', path: null });
    });

    it('detects tool payload JSON', () => {
        expect(looksLikeToolPayload('{"name":"grep","arguments":{"pattern":"x"}}')).toBe(true);
        expect(looksLikeToolPayload('{"status":"ok"}')).toBe(true);
        expect(looksLikeToolPayload('{"a":1}')).toBe(false);
        expect(looksLikeToolPayload('const x = 1;')).toBe(false);
    });
});

describe('resolveMode', () => {
    it('resolves built-in modes case-insensitively and the Execution alias', () => {
        expect(resolveMode('agent').label).toBe('Agent');
        expect(resolveMode('Execution').id).toBe('Agent');
        expect(resolveMode('').id).toBe('Harness');
        expect(resolveMode('Chat').autonomy).toBe('read-only');
        expect(resolveMode('Sentient').autonomy).toBe('maximum');
    });

    it('resolves custom modes', () => {
        const r = resolveMode('custom:rev', [{ id: 'rev', label: 'Reviewer', readOnly: true }]);
        expect(r).toMatchObject({ label: 'Reviewer', autonomy: 'read-only', isCustom: true });
    });
});

describe('chatFormat', () => {
    it('filters transcript rows', () => {
        expect(isTranscriptMessage({ role: 'user', content: 'hi' })).toBe(true);
        expect(isTranscriptMessage({ role: 'tool', content: 'x' })).toBe(false);
        expect(isTranscriptMessage({ role: 'assistant', content: '{"name":"x"}' })).toBe(false);
    });

    it('formats model ids', () => {
        expect(splitModelId('Ollama|qwen3:35b')).toEqual({ provider: 'Ollama', id: 'qwen3:35b' });
        expect(shortModelLabel('Ollama|library/qwen3:latest')).toBe('qwen3');
        expect(modelValue({ provider: 'ollama', id: 'x' })).toBe('Ollama|x');
        expect(isActiveModel('Ollama|x', { provider: 'ollama', id: 'x' })).toBe(true);
        expect(isActiveModel('Ollama|y', { provider: 'ollama', id: 'x' })).toBe(false);
    });

    it('formats numbers and times', () => {
        expect(formatTokens(950)).toBe('950');
        expect(formatTokens(2400)).toBe('2.4k');
        expect(formatTokens(250_000)).toBe('250k');
        expect(formatClock(65_000)).toBe('1:05');
        expect(formatClock(3_725_000)).toBe('1:02:05');
        expect(toEpochMs(1_700_000_000)).toBe(1_700_000_000_000);
        expect(toEpochMs(1_700_000_000_000)).toBe(1_700_000_000_000);
    });

    it('derives a conversation title', () => {
        expect(deriveTitle([{ role: 'user', content: '  fix   the build ' }], 'Chat 1')).toBe('fix the build');
        expect(deriveTitle([], 'Chat 1')).toBe('Chat 1');
    });
});
