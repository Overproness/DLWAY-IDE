/**
 * Composer autocompletion for `@` context mentions and `/` commands.
 * Pure functions — the composer owns the textarea, this owns the rules.
 */
import { SLASH_COMMANDS } from './slashCommands';

export interface ContextSource {
    /** Synthetic path the agent engine resolves at send time (see agent.ts resolveSpecialMentions). */
    path: string;
    name: string;
    description: string;
    icon: string;
}

export const CONTEXT_SOURCES: ContextSource[] = [
    { path: '__codebase__', name: '@codebase', description: 'Find relevant files automatically', icon: 'repo' },
    { path: '__problems__', name: '@problems', description: 'Current diagnostics', icon: 'warning' },
    { path: '__git__', name: '@git', description: 'Git diff and status', icon: 'git-branch' },
    { path: '__terminal__', name: '@terminal', description: 'Last terminal output', icon: 'terminal' },
    { path: '__symbol__', name: '@symbol', description: 'Workspace symbol lookup', icon: 'symbol-class' },
    { path: '__folder__', name: '@folder', description: 'Directory listing', icon: 'folder' },
    { path: '__docs__', name: '@docs', description: 'Documentation context', icon: 'book' },
    { path: '__web__', name: '@web', description: 'Search the web', icon: 'globe' },
];

export type SuggestionKind = 'context' | 'file' | 'command';

export interface Suggestion {
    key: string;
    kind: SuggestionKind;
    label: string;
    detail?: string;
    icon: string;
    /** Text that replaces the trigger token. */
    insert: string;
    /** For context sources and files. */
    path?: string;
}

export interface FileLike {
    name: string;
    path: string;
}

export interface TriggerToken {
    trigger: '@' | '/';
    query: string;
    /** Index in the text where the token starts. */
    start: number;
    end: number;
}

/** Find an `@…` or leading `/…` token that ends at the caret. */
export function findTriggerToken(text: string, caret: number): TriggerToken | null {
    const upto = text.slice(0, caret);
    const match = upto.match(/(^|\s)([@/][^\s@]*)$/);
    if (!match) return null;
    const token = match[2];
    const start = caret - token.length;
    const trigger = token[0] as '@' | '/';
    // Commands only make sense as the first word of the message.
    if (trigger === '/' && text.slice(0, start).trim().length > 0) return null;
    return { trigger, query: token.slice(1).toLowerCase(), start, end: caret };
}

function relativePath(path: string, root?: string | null): string {
    const norm = path.replace(/\\/g, '/');
    if (!root) return norm;
    const r = root.replace(/\\/g, '/').replace(/\/$/, '');
    return norm.startsWith(r + '/') ? norm.slice(r.length + 1) : norm;
}

/** Rank: prefix matches on the file name first, then substring matches. */
function rankFiles(files: FileLike[], query: string, limit: number): FileLike[] {
    if (!query) return files.slice(0, limit);
    const prefix: FileLike[] = [];
    const contains: FileLike[] = [];
    for (const f of files) {
        const n = f.name.toLowerCase();
        if (n.startsWith(query)) prefix.push(f);
        else if (n.includes(query) || f.path.toLowerCase().includes(query)) contains.push(f);
        if (prefix.length >= limit) break;
    }
    return [...prefix, ...contains].slice(0, limit);
}

export function buildSuggestions(
    token: TriggerToken,
    files: FileLike[],
    root?: string | null,
    fileLimit = 8,
): Suggestion[] {
    if (token.trigger === '/') {
        return SLASH_COMMANDS
            .filter((c) => c.name.slice(1).startsWith(token.query))
            .map((c) => ({
                key: `cmd:${c.name}`,
                kind: 'command' as const,
                label: c.name,
                detail: c.description,
                icon: c.icon,
                insert: c.name + ' ',
            }));
    }
    const sources = CONTEXT_SOURCES
        .filter((s) => s.name.slice(1).startsWith(token.query))
        .map((s) => ({
            key: `ctx:${s.path}`,
            kind: 'context' as const,
            label: s.name,
            detail: s.description,
            icon: s.icon,
            insert: s.name + ' ',
            path: s.path,
        }));
    const fileHits = rankFiles(files, token.query, fileLimit).map((f) => ({
        key: `file:${f.path}`,
        kind: 'file' as const,
        label: f.name,
        detail: relativePath(f.path, root),
        icon: 'file',
        insert: `@${f.name} `,
        path: f.path,
    }));
    return [...sources, ...fileHits];
}

/** Replace the trigger token with the suggestion; returns new text and caret. */
export function applySuggestion(text: string, token: TriggerToken, suggestion: Suggestion): { text: string; caret: number } {
    const before = text.slice(0, token.start);
    const after = text.slice(token.end).replace(/^\s+/, '');
    const next = before + suggestion.insert + after;
    return { text: next, caret: before.length + suggestion.insert.length };
}
