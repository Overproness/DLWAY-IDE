import { describe, expect, it } from 'vitest';
import { blockedMessage, effectiveAiAccess, isLocalProvider, isPrivateAddress, modelAllowed, parseAiAccess, providerListed, splitModelTag } from '../aiAccess';

describe('parseAiAccess', () => {
    it('reads the saved choice', () => {
        expect(parseAiAccess('{"local":false,"cloud":true}')).toEqual({ local: false, cloud: true });
    });
    it('treats the old "no AI" flag as both off, and nothing saved as both on', () => {
        expect(parseAiAccess(null, '1')).toEqual({ local: false, cloud: false });
        expect(parseAiAccess(null, null)).toEqual({ local: true, cloud: true });
        expect(parseAiAccess('not json', null)).toEqual({ local: true, cloud: true });
    });
    it('prefers the saved choice over the old flag', () => {
        expect(parseAiAccess('{"local":true,"cloud":false}', '1')).toEqual({ local: true, cloud: false });
    });
});

describe('business installations', () => {
    it('never allow cloud AI, whatever the person chose', () => {
        expect(effectiveAiAccess({ local: true, cloud: true }, { cloudBlocked: true })).toEqual({ local: true, cloud: false, cloudLocked: true });
        expect(effectiveAiAccess({ local: false, cloud: true }, { cloudBlocked: false })).toEqual({ local: false, cloud: true, cloudLocked: false });
    });
});

describe('local or cloud', () => {
    it('knows where a model runs', () => {
        expect(isLocalProvider('Ollama', 'http://127.0.0.1:11434')).toBe(true);
        expect(isLocalProvider('ollama', 'http://192.168.1.20:11434')).toBe(true);
        expect(isLocalProvider('ollama', 'https://ollama.example.com')).toBe(false); // a hosted gateway
        expect(isLocalProvider('anthropic')).toBe(false);
        expect(isLocalProvider('llama-cpp')).toBe(true);
        expect(isPrivateAddress('http://localhost:11434')).toBe(true);
        expect(isPrivateAddress('http://172.20.0.4')).toBe(true);
        expect(isPrivateAddress('http://8.8.8.8')).toBe(false);
    });
    it('reads model tags', () => {
        expect(splitModelTag('Ollama|phi4-mini:latest')).toEqual({ provider: 'ollama', model: 'phi4-mini:latest' });
        expect(splitModelTag('qwen3:8b')).toEqual({ provider: 'ollama', model: 'qwen3:8b' });
        expect(splitModelTag('')).toEqual({ provider: '', model: '' });
    });
});

describe('what may be used', () => {
    const none = { local: false, cloud: false, cloudLocked: false };
    const cloudOnly = { local: false, cloud: true, cloudLocked: false };
    const business = { local: true, cloud: false, cloudLocked: true };

    it('stops a local model when the person chose no AI (the phi4 case)', () => {
        expect(modelAllowed('Ollama|phi4-mini:latest', none)).toBe(false);
        expect(blockedMessage(none, 'Ollama|phi4-mini:latest')).toMatch(/AI is turned off/);
    });
    it('lets a cloud model through when only cloud AI is on, and stops a local one', () => {
        expect(blockedMessage(cloudOnly, 'Anthropic|claude-sonnet-4-5')).toBeNull();
        expect(blockedMessage(cloudOnly, 'Ollama|phi4-mini:latest')).toMatch(/on this computer is turned off/);
        expect(providerListed('Ollama', cloudOnly)).toBe(false);
        expect(providerListed('OpenAI', cloudOnly)).toBe(true);
    });
    it('keeps business users on local models', () => {
        expect(blockedMessage(business, 'OpenAI|gpt-5')).toMatch(/turned off by your organization/);
        expect(blockedMessage(business, 'Ollama|qwen3:8b', 'http://127.0.0.1:11434')).toBeNull();
        expect(providerListed('Anthropic', business)).toBe(false);
    });
    it('asks for a model when none is picked', () => {
        expect(blockedMessage({ local: true, cloud: true, cloudLocked: false }, '')).toMatch(/No model selected/);
    });
});
