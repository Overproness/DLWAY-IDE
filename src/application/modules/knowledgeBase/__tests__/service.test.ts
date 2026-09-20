import { describe, it, expect } from 'vitest';
import { slugify, KB_TEMPLATES, wikilinksToKbLinks, kbLinkTarget } from '../service';

describe('slugify', () => {
    it('lowercases and collapses non-alphanumeric runs to a single dash', () => {
        expect(slugify('My New Page')).toBe('my-new-page');
        expect(slugify('Deploy---Guide!!')).toBe('deploy-guide');
    });

    it('trims leading/trailing dashes', () => {
        expect(slugify('  Hello World  ')).toBe('hello-world');
    });

    it('handles an all-punctuation title as empty', () => {
        expect(slugify('!!!')).toBe('');
    });
});

describe('KB_TEMPLATES', () => {
    it('every template builds content containing the title as an H1', () => {
        for (const t of KB_TEMPLATES) {
            const body = t.build('My Title');
            expect(body.startsWith('# My Title')).toBe(true);
        }
    });

    it('has exactly the five documented templates', () => {
        expect(KB_TEMPLATES.map((t) => t.id).sort()).toEqual(
            ['adr', 'blank', 'design-doc', 'how-to', 'meeting-notes'].sort(),
        );
    });
});

describe('wikilinksToKbLinks', () => {
    it('rewrites a wikilink to a kb:// markdown link', () => {
        const out = wikilinksToKbLinks('See [[Deploy Guide]] for steps.');
        expect(out).toContain('[Deploy Guide](kb://Deploy%20Guide)');
    });

    it('leaves wikilinks inside fenced code blocks untouched', () => {
        const md = 'Real [[Link]] here.\n\n```\n[[Fake Link]]\n```\n';
        const out = wikilinksToKbLinks(md);
        expect(out).toContain('[Link](kb://Link)');
        expect(out).toContain('[[Fake Link]]');
        expect(out).not.toContain('[Fake Link](kb://');
    });

    it('handles multiple links on one line', () => {
        const out = wikilinksToKbLinks('[[A]] and [[B]]');
        expect(out).toBe('[A](kb://A) and [B](kb://B)');
    });
});

describe('kbLinkTarget', () => {
    it('extracts and decodes the page title from a kb:// href', () => {
        expect(kbLinkTarget('kb://Deploy%20Guide')).toBe('Deploy Guide');
    });

    it('returns null for a non-kb href', () => {
        expect(kbLinkTarget('https://example.com')).toBeNull();
    });
});
