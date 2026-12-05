import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { edaMode, setEdaMode, setStudioAiFeature, studioAiDependencies, studioAiOff } from '../studio/studioPreferences';

let data: Map<string, string>;

beforeEach(() => {
    data = new Map();
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => void data.set(key, value),
        removeItem: (key: string) => void data.delete(key),
    });
});
afterEach(() => vi.unstubAllGlobals());

describe('Studio preferences shared with the frame', () => {
    it('keeps the overview mode inside the web editor settings without losing the others', () => {
        expect(edaMode()).toBe('quick');
        data.set('studio:editorSettings', JSON.stringify({ fontSize: 14 }));
        setEdaMode('complete');
        expect(JSON.parse(data.get('studio:editorSettings')!)).toEqual({ fontSize: 14, edaMode: 'complete' });
        expect(edaMode()).toBe('complete');
        data.set('studio:editorSettings', '{not json');
        expect(edaMode()).toBe('quick');
    });

    it('turns an AI feature off in the switches and the policy, keeping project switches and controls', () => {
        data.set('dlway:ai-switches', JSON.stringify({ off: [], projects: { p1: ['research'] } }));
        data.set('dlway.desktop.ai-policy', JSON.stringify({ restrictions: { off: [], projects: {} }, controls: { maxRequests: 10 } }));
        setStudioAiFeature('copilot', false);
        expect(JSON.parse(data.get('dlway:ai-switches')!)).toEqual({ off: ['copilot'], projects: { p1: ['research'] } });
        const policy = JSON.parse(data.get('dlway.desktop.ai-policy')!);
        expect(policy.restrictions.off).toEqual(['copilot']);
        expect(policy.controls).toEqual({ maxRequests: 10 });
        expect(studioAiOff()).toEqual(['copilot']);
        setStudioAiFeature('copilot', true);
        expect(studioAiOff()).toEqual([]);
    });

    it('reads a feature turned off in either place, and ignores names it does not know', () => {
        data.set('dlway.desktop.ai-policy', JSON.stringify({ restrictions: { off: ['research', 'bogus'] } }));
        expect(studioAiOff()).toEqual(['research']);
        setStudioAiFeature('research', true);
        expect(studioAiOff()).toEqual([]);
    });

    it('knows what each feature needs on', () => {
        expect(studioAiDependencies('inline')).toEqual(['all', 'model', 'copilot', 'inline']);
        expect(studioAiDependencies('assist')).toEqual(['all', 'assist']);
        expect(studioAiDependencies('all')).toEqual(['all']);
    });
});
