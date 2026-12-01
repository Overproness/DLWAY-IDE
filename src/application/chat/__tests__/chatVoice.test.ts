import { describe, expect, it } from 'vitest';
import { toSpeakableText } from '../chatVoice';

describe('toSpeakableText', () => {
    it('reads prose and skips code', () => {
        const md = '## Done\n\nI fixed `clamp()` in [layoutSlice](src/a.ts).\n\n```ts\nconst x = 1;\n```\n\n- tests pass';
        expect(toSpeakableText(md)).toBe('Done I fixed clamp() in layoutSlice. (code block) tests pass');
    });

    it('caps the length', () => {
        expect(toSpeakableText('word '.repeat(400), 20).length).toBeLessThanOrEqual(20);
    });
});
