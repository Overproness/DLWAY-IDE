// Knowledge Base panel — a Notion-style wiki backed by plain markdown
// files in docs/wiki/. Page tree + editor/preview + backlinks/tags rail,
// all driven by the Rust knowledge_base module (Phase 0 findings-store
// styled findings table isn't used here — KB has its own index shape).

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from '../../../store';
import { knowledgeBaseRepository } from '../../../infrastructure/modules/knowledgeBase';
import { KB_TEMPLATES } from '../../../application/modules/knowledgeBase/service';
import type { KbIndex, PageMeta } from '../../../domain/modules/knowledgeBase';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelSpinner } from '../ModulePanelShell';
import PageEditor from './PageEditor';
import PagePreview from './PagePreview';
import { confirmed } from '../../../infrastructure/tauri/confirm';
import { promptDialog } from '../../../application/ui/appDialogs';

const KnowledgeBasePanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === 'knowledge-base';

    const [index, setIndex] = useState<KbIndex | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [message, setMessage] = useState('');

    const [currentPath, setCurrentPath] = useState<string | null>(null);
    const [markdown, setMarkdown] = useState('');
    const [dirty, setDirty] = useState(false);
    const [editMode, setEditMode] = useState(true);
    const [filter, setFilter] = useState('');
    const [tagFilter, setTagFilter] = useState<string | null>(null);
    const [newMenuOpen, setNewMenuOpen] = useState(false);
    const [saving, setSaving] = useState(false);

    const refresh = useCallback(async () => {
        if (!activeRoot) return;
        try {
            const idx = await knowledgeBaseRepository.index(activeRoot);
            setIndex(idx);
            return idx;
        } catch (e) {
            setError(String(e));
        }
    }, [activeRoot]);

    useEffect(() => {
        if (!open || !activeRoot) return;
        setLoading(true);
        setError(null);
        refresh().finally(() => setLoading(false));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeRoot]);

    const openPage = useCallback(
        async (path: string) => {
            if (!activeRoot) return;
            if (dirty && !await confirmed('Discard unsaved changes?')) return;
            try {
                const page = await knowledgeBaseRepository.readPage(activeRoot, path);
                setCurrentPath(path);
                setMarkdown(page.markdown);
                setDirty(false);
                setEditMode(false);
            } catch (e) {
                setMessage(String(e));
            }
        },
        [activeRoot, dirty],
    );

    const save = useCallback(async () => {
        if (!activeRoot || !currentPath) return;
        setSaving(true);
        try {
            await knowledgeBaseRepository.writePage(activeRoot, currentPath, markdown);
            setDirty(false);
            await refresh();
            setMessage('Saved');
        } catch (e) {
            setMessage(String(e));
        } finally {
            setSaving(false);
            setTimeout(() => setMessage(''), 2000);
        }
    }, [activeRoot, currentPath, markdown, refresh]);

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            const cmd = navigator.platform.toLowerCase().includes('mac') ? e.metaKey : e.ctrlKey;
            if (cmd && e.key.toLowerCase() === 's' && open && currentPath) {
                e.preventDefault();
                void save();
            }
        };
        if (open) window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [open, currentPath, save]);

    const createFromTemplate = useCallback(
        async (templateId: string) => {
            if (!activeRoot) return;
            setNewMenuOpen(false);
            const template = KB_TEMPLATES.find((t) => t.id === templateId);
            if (!template) return;
            const title = (await promptDialog('Page title', 'Untitled page'));
            if (!title) return;
            try {
                const result = await knowledgeBaseRepository.createPage(activeRoot, '', title, template.build(title));
                await refresh();
                await openPage(result.path);
            } catch (e) {
                setMessage(String(e));
            }
        },
        [activeRoot, refresh, openPage],
    );

    const navigateByTitle = useCallback(
        async (title: string) => {
            const found = index?.pages.find((p) => p.title.toLowerCase() === title.toLowerCase());
            if (found) {
                await openPage(found.path);
                return;
            }
            if (!activeRoot) return;
            if (!await confirmed(`"${title}" doesn't exist yet. Create it?`)) return;
            try {
                const result = await knowledgeBaseRepository.createPage(activeRoot, '', title, `# ${title}\n\n`);
                await refresh();
                await openPage(result.path);
            } catch (e) {
                setMessage(String(e));
            }
        },
        [index, activeRoot, refresh, openPage],
    );

    const initWiki = useCallback(async () => {
        if (!activeRoot) return;
        setLoading(true);
        try {
            await knowledgeBaseRepository.init(activeRoot);
            await refresh();
        } catch (e) {
            setError(String(e));
        } finally {
            setLoading(false);
        }
    }, [activeRoot, refresh]);

    const filteredPages = useMemo(() => {
        if (!index) return [];
        const q = filter.trim().toLowerCase();
        return index.pages.filter((p) => {
            if (tagFilter && !p.tags.includes(tagFilter)) return false;
            if (!q) return true;
            return p.title.toLowerCase().includes(q) || p.path.toLowerCase().includes(q);
        });
    }, [index, filter, tagFilter]);

    const currentPage: PageMeta | undefined = index?.pages.find((p) => p.path === currentPath);
    const backlinks = useMemo(
        () => (currentPath && index ? index.pages.filter((p) => p.links_out.includes(currentPath)) : []),
        [index, currentPath],
    );

    return (
        <ModulePanelShell
            moduleId="knowledge-base"
            title="Knowledge Base"
            codicon="book"
            status={index ? `${index.pages.length} pages · ${Object.keys(index.tags).length} tags` : undefined}
            actions={
                <>
                    <div style={{ position: 'relative' }}>
                        <button type="button" className="settings-button success" onClick={() => setNewMenuOpen((v) => !v)}>
                            + New page
                        </button>
                        {newMenuOpen && (
                            <div
                                style={{
                                    position: 'absolute',
                                    top: '100%',
                                    right: 0,
                                    marginTop: 4,
                                    background: 'var(--color-surface-overlay)',
                                    border: '1px solid var(--color-border)',
                                    borderRadius: 'var(--radius-md)',
                                    boxShadow: 'var(--shadow-md)',
                                    zIndex: 20,
                                    minWidth: 160,
                                }}
                            >
                                {KB_TEMPLATES.map((t) => (
                                    <div
                                        key={t.id}
                                        style={{ padding: '6px 12px', fontSize: 12, cursor: 'pointer' }}
                                        onClick={() => createFromTemplate(t.id)}
                                        onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--color-hover)')}
                                        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                                    >
                                        {t.label}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="book" message="Open a folder to use the Knowledge Base." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && !error && loading && <PanelSpinner />}
            {activeRoot && !error && !loading && index && index.pages.length === 0 && (
                <PanelEmptyState
                    codicon="book"
                    message="No wiki yet — initialize docs/wiki/ with a home page."
                    action={{ label: 'Initialize wiki', onClick: initWiki }}
                />
            )}
            {activeRoot && !error && !loading && index && index.pages.length > 0 && (
                <div style={{ display: 'flex', height: '100%' }}>
                    <div
                        style={{
                            width: 240,
                            flexShrink: 0,
                            borderRight: '1px solid var(--color-border)',
                            display: 'flex',
                            flexDirection: 'column',
                            overflow: 'hidden',
                        }}
                    >
                        <input
                            className="settings-input"
                            style={{ margin: 8, fontSize: 11 }}
                            placeholder="Filter pages…"
                            value={filter}
                            onChange={(e) => setFilter(e.target.value)}
                        />
                        <div style={{ flex: 1, overflowY: 'auto', padding: '0 8px' }}>
                            {filteredPages.map((p) => (
                                <div
                                    key={p.path}
                                    onClick={() => openPage(p.path)}
                                    style={{
                                        padding: '5px 8px',
                                        fontSize: 12,
                                        borderRadius: 4,
                                        cursor: 'pointer',
                                        background: p.path === currentPath ? 'var(--color-active)' : 'transparent',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                    }}
                                    title={p.path}
                                >
                                    {p.title}
                                </div>
                            ))}
                        </div>
                        {tagFilter && (
                            <div style={{ padding: 8, fontSize: 10, opacity: 0.7 }}>
                                Filtering by #{tagFilter}{' '}
                                <button type="button" className="settings-button" style={{ fontSize: 9 }} onClick={() => setTagFilter(null)}>
                                    clear
                                </button>
                            </div>
                        )}
                        <div style={{ borderTop: '1px solid var(--color-border)', padding: 8, maxHeight: 140, overflowY: 'auto' }}>
                            <div style={{ fontSize: 10, fontWeight: 600, marginBottom: 4, opacity: 0.7 }}>TAGS</div>
                            {Object.entries(index.tags)
                                .sort((a, b) => b[1] - a[1])
                                .map(([tag, count]) => (
                                    <div
                                        key={tag}
                                        onClick={() => setTagFilter(tag === tagFilter ? null : tag)}
                                        style={{ fontSize: 11, cursor: 'pointer', padding: '2px 0', opacity: tagFilter === tag ? 1 : 0.7 }}
                                    >
                                        #{tag} ({count})
                                    </div>
                                ))}
                        </div>
                    </div>

                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                        {!currentPath && (
                            <PanelEmptyState codicon="book" message="Select a page from the list, or create a new one." />
                        )}
                        {currentPath && (
                            <>
                                <div
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        padding: '6px 12px',
                                        borderBottom: '1px solid var(--color-border)',
                                        fontSize: 11,
                                    }}
                                >
                                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                        <span style={{ fontWeight: 600 }}>{currentPage?.title ?? currentPath}</span>
                                        {dirty && <span style={{ opacity: 0.5 }}>· unsaved</span>}
                                    </div>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                        <button type="button" className="settings-button" onClick={() => setEditMode((v) => !v)}>
                                            <i className={`codicon codicon-${editMode ? 'open-preview' : 'edit'}`} /> {editMode ? 'Preview' : 'Edit'}
                                        </button>
                                        <button type="button" className="settings-button success" disabled={!dirty || saving} onClick={save}>
                                            {saving ? 'Saving…' : 'Save'}
                                        </button>
                                    </div>
                                </div>
                                <div style={{ flex: 1, minHeight: 0 }}>
                                    {editMode ? (
                                        <PageEditor
                                            value={markdown}
                                            onChange={(v) => {
                                                setMarkdown(v);
                                                setDirty(true);
                                            }}
                                        />
                                    ) : (
                                        <PagePreview markdown={markdown} onNavigate={navigateByTitle} />
                                    )}
                                </div>
                            </>
                        )}
                    </div>

                    {currentPath && (
                        <div style={{ width: 220, flexShrink: 0, borderLeft: '1px solid var(--color-border)', padding: 10, overflowY: 'auto' }}>
                            <div style={{ fontSize: 10, fontWeight: 600, opacity: 0.7, marginBottom: 6 }}>ON THIS PAGE</div>
                            {(currentPage?.headings ?? []).map((h, i) => (
                                <div key={i} style={{ fontSize: 11, padding: '2px 0', opacity: 0.8 }}>
                                    {h}
                                </div>
                            ))}
                            <div style={{ fontSize: 10, fontWeight: 600, opacity: 0.7, marginTop: 14, marginBottom: 6 }}>
                                BACKLINKS ({backlinks.length})
                            </div>
                            {backlinks.map((b) => (
                                <div
                                    key={b.path}
                                    onClick={() => openPage(b.path)}
                                    style={{ fontSize: 11, padding: '3px 0', cursor: 'pointer', color: 'var(--color-accent-blue)' }}
                                >
                                    {b.title}
                                </div>
                            ))}
                            {currentPage && currentPage.tags.length > 0 && (
                                <>
                                    <div style={{ fontSize: 10, fontWeight: 600, opacity: 0.7, marginTop: 14, marginBottom: 6 }}>TAGS</div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                        {currentPage.tags.map((t) => (
                                            <span key={t} className="settings-badge" style={{ fontSize: 9 }}>
                                                #{t}
                                            </span>
                                        ))}
                                    </div>
                                </>
                            )}
                        </div>
                    )}
                </div>
            )}
            {message && (
                <div
                    style={{
                        position: 'absolute',
                        bottom: 8,
                        left: 8,
                        fontSize: 11,
                        padding: '4px 8px',
                        background: 'var(--color-surface-overlay)',
                        border: '1px solid var(--color-border)',
                        borderRadius: 'var(--radius-md)',
                    }}
                >
                    {message}
                </div>
            )}
        </ModulePanelShell>
    );
};

export default KnowledgeBasePanel;
