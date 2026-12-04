import { describe, expect, it } from 'vitest';
import { aiSkipped, FIRST_RUN_KEY, markFirstRunDone, setAiSkipped, shouldShowFirstRun } from '../firstRun';

function memory(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    return {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => void data.set(key, value),
        removeItem: (key: string) => void data.delete(key),
        data,
    };
}

describe('first-run setup', () => {
    it('shows on a fresh profile and not after it is done', () => {
        const store = memory();
        expect(shouldShowFirstRun(store)).toBe(true);
        markFirstRunDone(store);
        expect(shouldShowFirstRun(store)).toBe(false);
        // The older wizards are marked as seen too, so neither comes back on its own.
        expect(store.data.get('ollamaWizard.completed')).toBe('1');
        expect(store.data.get('agent.setup.done')).toBe('1');
    });

    it('is not shown to someone who went through both older wizards', () => {
        const store = memory({ 'ollamaWizard.completed': '1', 'agent.setup.done': '1' });
        expect(shouldShowFirstRun(store)).toBe(false);
        expect(store.data.get(FIRST_RUN_KEY)).toBe('1');
    });

    it('is shown when only one older wizard was seen', () => {
        expect(shouldShowFirstRun(memory({ 'ollamaWizard.completed': '1' }))).toBe(true);
    });

    it('is not shown when storage cannot be read', () => {
        expect(shouldShowFirstRun(null)).toBe(false);
    });

    it('remembers that AI was skipped, and forgets it when AI is chosen', () => {
        const store = memory();
        setAiSkipped(true, store);
        expect(aiSkipped(store)).toBe(true);
        setAiSkipped(false, store);
        expect(aiSkipped(store)).toBe(false);
    });
});
