// API Docs panel — OpenAPI spec editor with native reference rendering,
// structural lint, and a guarded try-it request console.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import MonacoEditor from '@monaco-editor/react';
import { useStore } from '../../../store';
import { apiDocsRepository } from '../../../infrastructure/modules/apiDocs';
import type { ApiOperation, OpenApiModel, SpecCandidate } from '../../../domain/modules/apiDocs';
import { problemsToMarkers } from '../../../application/modules/apiDocs/service';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelSpinner, PanelTabs } from '../ModulePanelShell';
import ReferenceView from './ReferenceView';
import TryItView from './TryItView';

type ViewId = 'edit' | 'reference' | 'try';

const ApiDocsPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const theme = useStore((s) => s.theme);
    const open = activeModulePanel === 'api-docs-swagger';

    const [candidates, setCandidates] = useState<SpecCandidate[]>([]);
    const [selectedPath, setSelectedPath] = useState<string | null>(null);
    const [specText, setSpecText] = useState('');
    const [model, setModel] = useState<OpenApiModel | null>(null);
    const [view, setView] = useState<ViewId>('reference');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [message, setMessage] = useState('');
    const [selectedOperation, setSelectedOperation] = useState<ApiOperation | undefined>();

    useEffect(() => {
        if (!open || !activeRoot) return;
        setLoading(true);
        setError(null);
        apiDocsRepository
            .detect(activeRoot)
            .then(async (found) => {
                setCandidates(found);
                if (found.length > 0) {
                    await loadSpec(found[0].path);
                }
            })
            .catch((e) => setError(String(e)))
            .finally(() => setLoading(false));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeRoot]);

    const loadSpec = useCallback(
        async (path: string) => {
            if (!activeRoot) return;
            try {
                const [text, parsed] = await Promise.all([
                    apiDocsRepository.readText(activeRoot, path),
                    apiDocsRepository.parseFile(activeRoot, path),
                ]);
                setSelectedPath(path);
                setSpecText(text);
                setModel(parsed);
            } catch (e) {
                setMessage(String(e));
            }
        },
        [activeRoot],
    );

    const reparse = useCallback(
        async (text: string) => {
            try {
                const parsed = await apiDocsRepository.parseText(text);
                setModel(parsed);
            } catch (e) {
                setMessage(String(e));
            }
        },
        [],
    );

    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    const onEditorChange = (value: string | undefined) => {
        const text = value ?? '';
        setSpecText(text);
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => void reparse(text), 500);
    };

    const save = useCallback(async () => {
        if (!activeRoot || !selectedPath) return;
        try {
            await apiDocsRepository.save(activeRoot, selectedPath, specText);
            setMessage('Saved');
        } catch (e) {
            setMessage(String(e));
        } finally {
            setTimeout(() => setMessage(''), 2000);
        }
    }, [activeRoot, selectedPath, specText]);

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            const cmd = navigator.platform.toLowerCase().includes('mac') ? e.metaKey : e.ctrlKey;
            if (cmd && e.key.toLowerCase() === 's' && open) {
                e.preventDefault();
                void save();
            }
        };
        if (open) window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [open, save]);

    const errorCount = model?.problems.filter((p) => p.severity === 'error').length ?? 0;
    const markers = useMemo(() => (model ? problemsToMarkers(model.problems) : []), [model]);
    const language = selectedPath?.endsWith('.json') ? 'json' : 'yaml';

    return (
        <ModulePanelShell
            moduleId="api-docs-swagger"
            title="API Docs"
            codicon="symbol-interface"
            status={model ? `${selectedPath} · OpenAPI ${model.version} · ${model.operations.length} paths · ${errorCount} issues` : undefined}
            actions={
                <>
                    {candidates.length > 1 && (
                        <select className="settings-select" value={selectedPath ?? ''} onChange={(e) => loadSpec(e.target.value)}>
                            {candidates.map((c) => (
                                <option key={c.path} value={c.path}>
                                    {c.path}
                                </option>
                            ))}
                        </select>
                    )}
                    <PanelTabs
                        tabs={[
                            { id: 'edit', label: 'Edit' },
                            { id: 'reference', label: 'Reference' },
                            { id: 'try', label: 'Try it' },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                    {view === 'edit' && (
                        <button type="button" className="settings-button success" onClick={save}>
                            Save
                        </button>
                    )}
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="symbol-interface" message="Open a folder to use API Docs." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && !error && loading && <PanelSpinner />}
            {activeRoot && !error && !loading && candidates.length === 0 && (
                <PanelEmptyState codicon="symbol-interface" message="No OpenAPI/Swagger spec found in this workspace." />
            )}
            {activeRoot && !error && !loading && model && (
                <div style={{ height: '100%', display: 'flex' }}>
                    {view === 'reference' && (
                        <div style={{ width: 220, borderRight: '1px solid var(--color-border)', overflowY: 'auto', padding: 8 }}>
                            {model.problems.length > 0 && (
                                <div style={{ marginBottom: 12 }}>
                                    <div style={{ fontSize: 10, fontWeight: 600, opacity: 0.7 }}>PROBLEMS ({model.problems.length})</div>
                                    {model.problems.map((p, i) => (
                                        <div
                                            key={i}
                                            style={{
                                                fontSize: 10,
                                                padding: '3px 0',
                                                color:
                                                    p.severity === 'error'
                                                        ? 'var(--color-accent-red)'
                                                        : p.severity === 'warning'
                                                          ? 'var(--color-accent-yellow)'
                                                          : 'var(--color-text-muted)',
                                            }}
                                            title={p.message}
                                        >
                                            {p.rule}: {p.message.length > 40 ? `${p.message.slice(0, 40)}…` : p.message}
                                        </div>
                                    ))}
                                </div>
                            )}
                            <div style={{ fontSize: 10, fontWeight: 600, opacity: 0.7 }}>OPERATIONS</div>
                            {model.operations.map((op) => (
                                <div
                                    key={op.id}
                                    style={{ fontSize: 11, padding: '3px 0', cursor: 'pointer' }}
                                    onClick={() => {
                                        setSelectedOperation(op);
                                        document.getElementById(`op-${op.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                                    }}
                                >
                                    <span style={{ opacity: 0.6, textTransform: 'uppercase', fontSize: 9 }}>{op.method}</span> {op.path}
                                </div>
                            ))}
                        </div>
                    )}
                    <div style={{ flex: 1, minWidth: 0 }}>
                        {view === 'edit' && (
                            <MonacoEditor
                                height="100%"
                                language={language}
                                theme={theme}
                                value={specText}
                                onChange={onEditorChange}
                                onMount={(editor, monaco) => {
                                    const model2 = editor.getModel();
                                    if (model2) {
                                        monaco.editor.setModelMarkers(
                                            model2,
                                            'apidocs',
                                            markers.map((m) => ({ ...m, severity: m.severity === 'error' ? 8 : m.severity === 'warning' ? 4 : 2 })),
                                        );
                                    }
                                }}
                                options={{ minimap: { enabled: false }, fontSize: 12 }}
                            />
                        )}
                        {view === 'reference' && <ReferenceView model={model} />}
                        {view === 'try' && <TryItView model={model} operation={selectedOperation} />}
                    </div>
                </div>
            )}
            {message && (
                <div style={{ position: 'absolute', bottom: 8, left: 8, fontSize: 11, padding: '4px 8px', background: 'var(--color-surface-overlay)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)' }}>
                    {message}
                </div>
            )}
        </ModulePanelShell>
    );
};

export default ApiDocsPanel;
