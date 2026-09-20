// Pure Knowledge Base helpers: slugify (mirrors the Rust implementation in
// knowledge_base.rs exactly, for instant client-side filename preview),
// page templates, and the fence-aware [[wikilink]] → markdown-link
// transform used by the preview renderer.

import type { KbTemplateId } from '../../../domain/modules/knowledgeBase';

/** Mirrors knowledge_base.rs::slugify — lowercase, non-alnum runs collapse to one '-', trimmed. */
export function slugify(title: string): string {
    let out = '';
    let lastDash = false;
    for (const ch of title) {
        if (/[a-zA-Z0-9]/.test(ch)) {
            out += ch.toLowerCase();
            lastDash = false;
        } else if (!lastDash) {
            out += '-';
            lastDash = true;
        }
    }
    return out.replace(/^-+|-+$/g, '');
}

export interface KbTemplateDef {
    id: KbTemplateId;
    label: string;
    build: (title: string) => string;
}

export const KB_TEMPLATES: KbTemplateDef[] = [
    { id: 'blank', label: 'Blank page', build: (title) => `# ${title}\n\n` },
    {
        id: 'meeting-notes',
        label: 'Meeting notes',
        build: (title) => `# ${title}\n\nDate: \nAttendees: \n\n## Agenda\n\n## Notes\n\n## Action items\n`,
    },
    {
        id: 'adr',
        label: 'ADR',
        build: (title) => `# ${title}\n\nStatus: Proposed\n\n## Context\n\n## Decision\n\n## Consequences\n`,
    },
    {
        id: 'design-doc',
        label: 'Design doc',
        build: (title) =>
            `# ${title}\n\n## Problem\n\n## Goals\n\n## Non-goals\n\n## Design\n\n## Alternatives considered\n`,
    },
    {
        id: 'how-to',
        label: 'How-to',
        build: (title) => `# ${title}\n\n## Prerequisites\n\n## Steps\n\n1. \n\n## Verification\n`,
    },
];

/**
 * Rewrites `[[Page Title]]` to `[Page Title](kb://Page%20Title)` for
 * react-markdown rendering, skipping fenced code blocks (mirrors the
 * backend's fence-aware tag/link extraction) so a code sample showing
 * literal wikilink syntax never becomes a clickable link.
 */
export function wikilinksToKbLinks(markdown: string): string {
    const lines = markdown.split('\n');
    let inFence = false;
    const out: string[] = [];
    for (const line of lines) {
        if (line.trim().startsWith('```')) {
            inFence = !inFence;
            out.push(line);
            continue;
        }
        if (inFence) {
            out.push(line);
        } else {
            out.push(
                line.replace(/\[\[([^\]]+)\]\]/g, (_m, title: string) => {
                    const trimmed = title.trim();
                    return `[${trimmed}](kb://${encodeURIComponent(trimmed)})`;
                }),
            );
        }
    }
    return out.join('\n');
}

/** Extracts the page title from a `kb://...` link href produced above. */
export function kbLinkTarget(href: string): string | null {
    if (!href.startsWith('kb://')) return null;
    try {
        return decodeURIComponent(href.slice('kb://'.length));
    } catch {
        return href.slice('kb://'.length);
    }
}
