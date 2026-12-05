import { describe, expect, it } from 'vitest';
import { findHelpPage, helpGroups, helpLinkTarget, HELP_HOME, searchHelp } from '../helpContent';

describe('DLWAY Help content', () => {
    it('has the desktop page first, then the documentation and the tutorials', () => {
        const groups = helpGroups();
        expect(groups[0].pages[0].id).toBe(HELP_HOME);
        expect(findHelpPage(HELP_HOME)?.content).toContain('Not in DLWAY Desktop yet');
        expect(groups.some((g) => g.pages.some((p) => p.id === 'docs/introduction'))).toBe(true);
        expect(groups.some((g) => g.pages.some((p) => p.id.startsWith('tutorials/')))).toBe(true);
    });

    it('follows the website links between pages, and leaves other links to the browser', () => {
        expect(helpLinkTarget('/docs/quick-start')).toBe('docs/quick-start');
        expect(helpLinkTarget('https://dlway.org/docs/quick-start#top')).toBe('docs/quick-start');
        expect(helpLinkTarget('/docs')).toBe('docs/introduction');
        expect(helpLinkTarget('/tutorials')).toMatch(/^tutorials\//);
        expect(helpLinkTarget('/docs/no-such-page')).toBeNull();
        expect(helpLinkTarget('https://ollama.com/download')).toBeNull();
    });

    it('finds pages by every word of the query, title matches first', () => {
        const results = searchHelp('quick start');
        expect(results[0].id).toBe('docs/quick-start');
        expect(searchHelp('')).toEqual([]);
        expect(searchHelp('zzzz-not-a-word')).toEqual([]);
    });
});
