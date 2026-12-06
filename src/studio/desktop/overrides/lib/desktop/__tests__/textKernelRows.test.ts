import { describe, expect, it } from 'vitest';
import { bodyOf, decodeNumbers, languageOf, repliesOf, RowResults, sameClean, SKIP, splitFields, tokenOptions } from '../textKernelRows';

const decode = (bytes: Uint8Array): string[] => new TextDecoder().decode(bytes).split('\u0000');

describe('texts going to Rust', () => {
    it('go as one body, and a text that cannot go as it is goes as SKIP', () => {
        expect(decode(bodyOf(['one', '', 'a\u0000b', 'c\u001fd', 'naïve 東京 😀']))).toEqual(['one', '', SKIP, SKIP, 'naïve 東京 😀']);
        // A lone surrogate would arrive as U+FFFD, another text.
        expect(decode(bodyOf(['x\ud83d', '\ude00y', '😀']))).toEqual([SKIP, SKIP, '😀']);
        expect(bodyOf([]).length).toBe(0);
    });

    it('come back one result per text', () => {
        const bytes = new TextEncoder().encode(['a\u001fb', '', SKIP].join('\u0000'));
        expect(repliesOf(bytes, 3)).toEqual(['a\u001fb', '', SKIP]);
        expect(repliesOf(new Uint8Array(), 0)).toEqual([]);
        expect(() => repliesOf(bytes, 2)).toThrow('3 results came back for 2 texts.');
    });

    it('read back as the page has them', () => {
        expect(splitFields('')).toEqual([]);
        expect(splitFields('runner\u001frun')).toEqual(['runner', 'run']);
        expect(languageOf('en\u001f0.5')).toEqual({ language: 'en', confidence: 0.5 });
        // Rust writes the shortest digits that read back as the same number.
        expect(parseFloat('0.30000000000000004')).toBe(0.1 + 0.2);
        expect(decodeNumbers({ a: [1, { $f: 'NaN' }, { $f: '-Infinity' }], b: { $f: 'Infinity' } })).toEqual({ a: [1, NaN, -Infinity], b: Infinity });
    });
});

describe('a step calling for the results', () => {
    const tokens = (texts: string[], raw: string[]) => new RowResults(texts, raw, splitFields, sameClean({ stopwords: 'en', minLength: 2 }));

    it('gets each text its result, in order, and the page does a skipped one', () => {
        const rows = tokens(['the cats', '東京', 'dogs'], ['cats', SKIP, 'dogs']);
        expect(rows.take('the cats', { stopwords: 'en', minLength: 2 })).toEqual(['cats']);
        expect(rows.take('東京', { stopwords: 'en', minLength: 2 })).toBeUndefined();
        expect(rows.take('dogs', { stopwords: 'en', minLength: 2, lowercase: true })).toEqual(['dogs']);
        expect(rows.native).toBe(2);
        // Past the end: the page.
        expect(rows.take('more', { stopwords: 'en', minLength: 2 })).toBeUndefined();
    });

    it('never gets a result for another text or other options: from there on the page does every call', () => {
        const other = tokens(['a b', 'c d'], ['a\u001fb', 'c\u001fd']);
        expect(other.take('a b!', { stopwords: 'en', minLength: 2 })).toBeUndefined();
        expect(other.take('c d', { stopwords: 'en', minLength: 2 })).toBeUndefined();
        const options = tokens(['a b'], ['a\u001fb']);
        expect(options.take('a b', { stopwords: 'de', minLength: 2 })).toBeUndefined();
        const locale = tokens(['a b'], ['a\u001fb']);
        expect(locale.take('a b', { stopwords: 'en', minLength: 2, locale: 'ja' })).toBeUndefined();
        expect(other.native + options.native + locale.native).toBe(0);
    });

    it('reads Text Tokens settings as the step does', () => {
        expect(tokenOptions({ column: 'review' })).toEqual({ lowercase: true, removeNumbers: false, minLength: 1, stopwords: null, extraStopwords: [], stem: false });
        expect(tokenOptions({ language: 'en', minLength: '3.7', customStopwords: ' film, , movie ', stem: true, lowercase: false, removeNumbers: true })).toEqual({
            lowercase: false,
            removeNumbers: true,
            minLength: 3,
            stopwords: 'en',
            extraStopwords: ['film', 'movie'],
            stem: true,
        });
        expect(tokenOptions({ locale: 'ja' })).toBeNull();
    });
});
