// "DLWAY Help" (docs/native-port/15 item 10, docs/mvs/04-ide-core.md C-11): the website's documentation and tutorials,
// vendored with the Studio (src/studio/vendor/lib/content, through scripts/studio-sync.mjs), readable offline, plus
// the page on what is different in the desktop app (docs/desktop-differences.md).
import { DOC_GROUPS } from '../../studio/vendor/lib/content/docs';
import { TUTORIALS } from '../../studio/vendor/lib/content/tutorials';
import desktopDifferences from '../../../docs/desktop-differences.md?raw';

export interface HelpPage {
    /** `docs/<slug>`, `tutorials/<slug>` or `desktop/<slug>`: the same paths as on dlway.org. */
    id: string;
    title: string;
    description: string;
    content: string;
    meta?: string;
}

export interface HelpGroup {
    title: string;
    pages: HelpPage[];
}

const DESKTOP: HelpPage = {
    id: 'desktop/differences',
    title: 'What is different in DLWAY Desktop',
    description: 'Where the desktop app keeps your work, runs Python and trains models, and what it does not have yet.',
    content: desktopDifferences,
};

let groups: HelpGroup[] | null = null;

export function helpGroups(): HelpGroup[] {
    if (groups) return groups;
    const docs: HelpGroup[] = DOC_GROUPS.map((group) => ({
        title: group.title,
        pages: group.items.map((page) => ({ id: `docs/${page.slug}`, title: page.title, description: page.description, content: page.content, meta: page.readTime })),
    }));
    const categories = [...new Set(TUTORIALS.map((t) => t.category))];
    const tutorials: HelpGroup[] = categories.map((category) => ({
        title: `Tutorials: ${category}`,
        pages: TUTORIALS.filter((t) => t.category === category).map((t) => ({
            id: `tutorials/${t.slug}`,
            title: t.title,
            description: t.description,
            content: t.content,
            meta: `${t.difficulty} · ${t.time}`,
        })),
    }));
    groups = [{ title: 'DLWAY Desktop', pages: [DESKTOP] }, ...docs, ...tutorials];
    return groups;
}

export const HELP_HOME = DESKTOP.id;

export function findHelpPage(id: string): HelpPage | null {
    for (const group of helpGroups()) {
        const page = group.pages.find((p) => p.id === id);
        if (page) return page;
    }
    return null;
}

/**
 * The page a link in an article points to, when it is one of these pages: `/docs/x`, `/tutorials/x`, `/docs`
 * (the first page) and `/tutorials` (the first tutorial). Other links go to the browser.
 */
export function helpLinkTarget(href: string): string | null {
    const path = href.replace(/^https?:\/\/(www\.)?dlway\.org/, '').split('#')[0].replace(/\/+$/, '');
    if (path === '/docs') return helpGroups().find((g) => g.pages[0]?.id.startsWith('docs/'))?.pages[0].id ?? null;
    if (path === '/tutorials') return helpGroups().find((g) => g.pages[0]?.id.startsWith('tutorials/'))?.pages[0].id ?? null;
    const match = /^\/(docs|tutorials)\/([\w-]+)$/.exec(path);
    if (!match) return null;
    const id = `${match[1]}/${match[2]}`;
    return findHelpPage(id) ? id : null;
}

/** Pages whose title, description or text contain every word of the query; title matches first. */
export function searchHelp(query: string, limit = 30): HelpPage[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    const scored: { page: HelpPage; score: number }[] = [];
    for (const group of helpGroups()) {
        for (const page of group.pages) {
            const title = page.title.toLowerCase();
            const description = page.description.toLowerCase();
            const text = page.content.toLowerCase();
            if (!words.every((w) => title.includes(w) || description.includes(w) || text.includes(w))) continue;
            const score = words.reduce((sum, w) => sum + (title.includes(w) ? 10 : 0) + (description.includes(w) ? 3 : 0) + (text.split(w).length - 1 > 0 ? 1 : 0), 0);
            scored.push({ page, score });
        }
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.page);
}
