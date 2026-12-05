// "DLWAY Help": the website's documentation and tutorials, offline, with search (docs/native-port/15 item 10).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { EditorTab } from '../../store/types';
import { findHelpPage, helpGroups, helpLinkTarget, HELP_HOME, searchHelp } from '../../application/help/helpContent';
import { helpPageOf, openHelp } from '../../application/help/openHelp';

const muted = 'color-mix(in srgb, var(--vscode-foreground) 62%, transparent)';
const border = 'var(--vscode-panel-border, rgba(128, 128, 128, 0.25))';

const HelpView: React.FC<{ tab: EditorTab }> = ({ tab }) => {
    const pageId = helpPageOf(tab);
    const page = findHelpPage(pageId) ?? findHelpPage(HELP_HOME)!;
    const [query, setQuery] = useState('');
    const results = useMemo(() => searchHelp(query), [query]);
    const article = useRef<HTMLDivElement>(null);

    useEffect(() => {
        article.current?.scrollTo({ top: 0 });
    }, [page.id]);

    const components = useMemo<Components>(
        () => ({
            a: ({ href, children }) => (
                <a
                    href={href}
                    onClick={(event) => {
                        event.preventDefault();
                        if (!href) return;
                        const target = helpLinkTarget(href);
                        if (target) openHelp(target);
                        else if (/^https?:/.test(href)) window.open(href, '_blank', 'noopener,noreferrer');
                        else window.open(`https://dlway.org${href.startsWith('/') ? '' : '/'}${href}`, '_blank', 'noopener,noreferrer');
                    }}
                    style={{ color: 'var(--vscode-textLink-foreground)' }}
                >
                    {children}
                </a>
            ),
            pre: ({ children }) => (
                <pre
                    style={{
                        background: 'var(--vscode-textCodeBlock-background, rgba(128, 128, 128, 0.12))',
                        border: `1px solid ${border}`,
                        borderRadius: 8,
                        padding: '10px 12px',
                        overflowX: 'auto',
                        fontFamily: 'var(--vscode-editor-font-family, monospace)',
                        fontSize: 12.5,
                        lineHeight: 1.5,
                    }}
                >
                    {children}
                </pre>
            ),
        }),
        [],
    );

    const navItem = (id: string, title: string, meta?: string) => (
        <button
            key={id}
            type="button"
            onClick={() => openHelp(id)}
            aria-current={id === page.id ? 'page' : undefined}
            style={{
                display: 'block',
                width: '100%',
                textAlign: 'left',
                padding: '4px 10px',
                border: 'none',
                borderRadius: 6,
                background: id === page.id ? 'var(--vscode-list-activeSelectionBackground, var(--brand-soft))' : 'transparent',
                color: id === page.id ? 'var(--vscode-list-activeSelectionForeground, var(--vscode-foreground))' : 'var(--vscode-foreground)',
                fontSize: 12.5,
                cursor: 'pointer',
            }}
        >
            {title}
            {meta && <span style={{ display: 'block', fontSize: 10.5, color: muted }}>{meta}</span>}
        </button>
    );

    return (
        <div style={{ display: 'flex', width: '100%', height: '100%', minHeight: 0, background: 'var(--vscode-editor-background)', color: 'var(--vscode-foreground)' }}>
            <nav aria-label="Help pages" style={{ width: 270, flexShrink: 0, borderRight: `1px solid ${border}`, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
                <div style={{ padding: 10, borderBottom: `1px solid ${border}` }}>
                    <input
                        type="search"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search help"
                        aria-label="Search help"
                        style={{
                            width: '100%',
                            padding: '6px 8px',
                            borderRadius: 6,
                            border: `1px solid var(--vscode-input-border, ${border})`,
                            background: 'var(--vscode-input-background)',
                            color: 'var(--vscode-input-foreground)',
                            fontSize: 12.5,
                        }}
                    />
                </div>
                <div style={{ overflowY: 'auto', padding: '6px 6px 16px' }}>
                    {query.trim() ? (
                        results.length ? (
                            results.map((p) => navItem(p.id, p.title, p.meta))
                        ) : (
                            <p style={{ fontSize: 12, color: muted, padding: '4px 10px' }}>No page mentions that.</p>
                        )
                    ) : (
                        helpGroups().map((group) => (
                            <div key={group.title} style={{ marginBottom: 8 }}>
                                <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: muted, padding: '8px 10px 4px' }}>{group.title}</div>
                                {group.pages.map((p) => navItem(p.id, p.title))}
                            </div>
                        ))
                    )}
                </div>
            </nav>
            <div ref={article} style={{ flex: 1, minWidth: 0, overflowY: 'auto' }}>
                <article style={{ maxWidth: 820, margin: '0 auto', padding: '28px 36px 64px', fontSize: 14, lineHeight: 1.65 }}>
                    <h1 style={{ fontSize: 26, fontWeight: 700, margin: '0 0 6px', fontFamily: 'var(--font-display, inherit)' }}>{page.title}</h1>
                    <p style={{ margin: '0 0 20px', color: muted }}>
                        {page.description}
                        {page.meta && <span> · {page.meta}</span>}
                    </p>
                    <div className="dlway-help-article">
                        <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
                            {page.content}
                        </ReactMarkdown>
                    </div>
                </article>
            </div>
        </div>
    );
};

export default HelpView;
