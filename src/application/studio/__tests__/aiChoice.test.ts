import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../tauri_bridge', () => ({ invoke: vi.fn() }));
vi.mock('../../../store', () => ({ useStore: { getState: () => ({}), subscribe: () => () => {} } }));

describe('the IDE AI choice', () => {
    it('names the agent\'s model and provider, the saved keys (not their values) and the addresses', async () => {
        const { aiChoiceFrom } = await import('../aiChoice');
        const choice = aiChoiceFrom(
            { agentModel: 'gpt-4o', ollamaUrl: 'http://localhost:11434', availableModels: [{ id: 'gpt-4o', provider: 'openai' }, { id: 'qwen', provider: 'ollama' }] },
            { openai: '••••••••abcd', anthropic: '', openai_base_url: 'https://proxy', elevenlabs_voice_id: 'v1' },
        );
        expect(choice).toEqual({ ollamaUrl: 'http://localhost:11434', model: 'gpt-4o', provider: 'openai', ollamaModels: ['qwen'], keys: ['openai'], baseUrls: { openai_base_url: 'https://proxy' } });
        expect(JSON.stringify(choice)).not.toContain('abcd');
    });

    it('treats a model it does not list as an Ollama model, and no model as none', async () => {
        const { aiChoiceFrom } = await import('../aiChoice');
        expect(aiChoiceFrom({ agentModel: 'mystery:7b' }, {}).provider).toBe('ollama');
        expect(aiChoiceFrom({}, {})).toMatchObject({ provider: '', model: '', ollamaUrl: 'http://localhost:11434' });
    });
});
