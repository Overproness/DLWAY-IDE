import { describe, expect, it } from 'vitest';
import { isHighwayApiModel, isTrivialChat, looksLikeActionRequest } from '../promptHeuristics';

describe('looksLikeActionRequest', () => {
    it('matches instructions', () => {
        expect(looksLikeActionRequest('fix the failing test')).toBe(true);
        expect(looksLikeActionRequest('Can you please add a README?')).toBe(true);
    });

    it('ignores questions and single words', () => {
        expect(looksLikeActionRequest('how do I fix this?')).toBe(false);
        expect(looksLikeActionRequest('what does this build script do')).toBe(false);
        expect(looksLikeActionRequest('test')).toBe(false);
    });
});

describe('isTrivialChat', () => {
    it('matches small talk', () => {
        expect(isTrivialChat('Hello!', false)).toBe(true);
        expect(isTrivialChat('who are you?', false)).toBe(true);
    });

    it('leaves real work and attachments to the full loop', () => {
        expect(isTrivialChat('hello, refactor main.rs', false)).toBe(false);
        expect(isTrivialChat('hi', true)).toBe(false);
    });
});

describe('isHighwayApiModel', () => {
    it('recognises the Highway API model id', () => {
        expect(isHighwayApiModel('highwayapi|claude-opus-4-8')).toBe(true);
        expect(isHighwayApiModel('Ollama|qwen3:8b')).toBe(false);
        expect(isHighwayApiModel(undefined)).toBe(false);
    });
});
