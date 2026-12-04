import { describe, expect, it } from 'vitest';
import { LOCAL_CREDENTIAL, ollamaEndpoint, studioSettingsFrom, type StudioAiSettings } from '../aiProfiles';

const choice = (over: Partial<Parameters<typeof studioSettingsFrom>[0]> = {}) => ({
    ollamaUrl: 'http://localhost:11434',
    model: 'qwen2.5:7b',
    provider: 'ollama',
    ollamaModels: ['qwen2.5:7b', 'llama3.2'],
    keys: [] as string[],
    baseUrls: {} as Record<string, string>,
    ...over,
});

describe('Studio AI connections from the IDE', () => {
    it('makes an Ollama connection with the model the agent uses, and makes it active', () => {
        const settings = studioSettingsFrom(choice(), null);
        expect(settings.profiles).toEqual([
            expect.objectContaining({ id: 'ide-ollama', provider: 'openai-compatible', endpoint: 'http://localhost:11434/v1', model: 'qwen2.5:7b', credentialRef: LOCAL_CREDENTIAL }),
        ]);
        expect(settings.activeProfileId).toBe('ide-ollama');
        expect(settings.research).toEqual({ inheritCopilot: true, maxRequests: 60, maxTokens: 250000, shareImages: false });
    });

    it('adds a connection per saved key, using the IDE key and address, and follows the agent to the cloud', () => {
        const settings = studioSettingsFrom(choice({ model: 'claude-sonnet-4', provider: 'anthropic', keys: ['anthropic', 'google', 'elevenlabs_api_key'], baseUrls: { anthropic_base_url: 'https://proxy.example/' } }), null);
        const byId = Object.fromEntries(settings.profiles.map((p) => [p.id, p]));
        expect(Object.keys(byId)).toEqual(['ide-ollama', 'ide-anthropic', 'ide-google']);
        expect(byId['ide-anthropic']).toMatchObject({ provider: 'anthropic', endpoint: 'https://proxy.example', model: 'claude-sonnet-4', credentialRef: 'ide.anthropic' });
        expect(byId['ide-google']).toMatchObject({ provider: 'gemini', model: '', credentialRef: 'ide.google' });
        expect(byId['ide-ollama'].model).toBe('qwen2.5:7b');
        expect(settings.activeProfileId).toBe('ide-anthropic');
    });

    it('keeps what the Studio learned about an unchanged connection and the person\'s preferences', () => {
        const first = studioSettingsFrom(choice(), null);
        const tested: StudioAiSettings = { ...first, preferences: { tone: 'short' }, profiles: first.profiles.map((p) => ({ ...p, testedAt: 5 })) };
        expect(studioSettingsFrom(choice(), tested).profiles[0].testedAt).toBe(5);
        expect(studioSettingsFrom(choice(), tested).preferences).toEqual({ tone: 'short' });
        expect(studioSettingsFrom(choice({ model: 'llama3.2' }), tested).profiles[0].testedAt).toBeNull();
    });

    it('falls back to Ollama when the agent\'s provider has no key, and drops empty Studio defaults', () => {
        const current: StudioAiSettings = { version: 2, activeProfileId: 'previous-copilot', preferences: {}, research: { inheritCopilot: true, maxRequests: 1, maxTokens: 2, shareImages: true }, profiles: [{ id: 'previous-copilot', name: 'Default', provider: 'anthropic', endpoint: 'https://api.anthropic.com', model: '', credentialRef: 'previous-copilot', rememberKey: false, testedAt: null }] };
        const settings = studioSettingsFrom(choice({ provider: 'openai', model: 'gpt-4o' }), current);
        expect(settings.profiles.map((p) => p.id)).toEqual(['ide-ollama']);
        expect(settings.activeProfileId).toBe('ide-ollama');
        expect(settings.research.shareImages).toBe(true);
    });

    it('reads Ollama addresses however they were written', () => {
        expect(ollamaEndpoint('http://127.0.0.1:11434/')).toBe('http://127.0.0.1:11434/v1');
        expect(ollamaEndpoint('http://box:11434/v1')).toBe('http://box:11434/v1');
        expect(ollamaEndpoint('http://box:11434/api')).toBe('http://box:11434/v1');
        expect(ollamaEndpoint('')).toBe('http://localhost:11434/v1');
    });
});
